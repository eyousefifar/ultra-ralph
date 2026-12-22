//! macOS App Nap / idle-sleep keep-alive.
//!
//! Holds an `NSProcessInfo` activity for the app lifetime, mirroring Electron's
//! `powerSaveBlocker` while sessions are attached. The macOS implementation is
//! compiled only on macOS; Linux/Windows get a no-op guard so `cargo check` and
//! tests work everywhere.

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2_foundation::{NSActivityOptions, NSObject, NSProcessInfo, NSString};

    pub struct ActivityGuard {
        activity: Option<Retained<NSObject>>,
    }

    // Retained<NSObject> is an Objective-C object token; NSProcessInfo's
    // endActivity is documented as thread-safe for tokens it returned.
    unsafe impl Send for ActivityGuard {}
    unsafe impl Sync for ActivityGuard {}

    impl ActivityGuard {
        pub fn begin(reason: &str) -> Self {
            let info = NSProcessInfo::processInfo();
            let options = NSActivityOptions::NSActivityUserInitiated
                | NSActivityOptions::NSActivityIdleSystemSleepDisabled;
            let token = unsafe {
                info.beginActivityWithOptions_reason(options, &NSString::from_str(reason))
            };
            Self {
                activity: Some(token),
            }
        }

        pub fn end(&mut self) {
            if let Some(token) = self.activity.take() {
                let info = NSProcessInfo::processInfo();
                unsafe {
                    info.endActivity(&token);
                }
            }
        }
    }

    impl Drop for ActivityGuard {
        fn drop(&mut self) {
            self.end();
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    #[derive(Debug, Default)]
    pub struct ActivityGuard;

    impl ActivityGuard {
        pub fn begin(_reason: &str) -> Self {
            Self
        }

        pub fn end(&mut self) {}
    }
}

pub use imp::ActivityGuard;

/// Begin the app-lifetime activity. Reason text is visible in `pmset -g assertions`.
pub fn begin_app_activity() -> ActivityGuard {
    ActivityGuard::begin("Ultra Ralph keeps engine sessions and PTY streams alive")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_can_be_created_and_released() {
        let mut guard = begin_app_activity();
        guard.end();
        drop(guard);
    }
}
