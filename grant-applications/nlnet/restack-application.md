# NLnet Restack application — saved copy

The NLnet form requires an 8-character security token emailed by `token-request@nlnet.nl`.
Send `emails/nlnet-token-request.txt` from `eyousefifar@gmail.com`, then paste the token into the open NLnet form tab (or share it to finish submission).

## Selected fund
Restack Fund

## Proposal title
jitsi-rust: Conformance-First Rust Reimplementation of the Jitsi Conferencing Stack

## Project website(s) / repositories
https://github.com/eyousefifar/jitsi-rust

## Summary
jitsi-rust is a ground-up Rust reimplementation of the Jitsi conferencing stack (video bridge/SFU, conference focus, and XMPP server) targeting wire compatibility with stock Jitsi clients. This project will take the existing research and Colibri2 protocol crate to a testable M1 milestone: complete typed protocol models and byte-exact XML/Jingle fixtures for core conference control, implement a minimal Jitsi-compatible focus and XMPP control path, and publish a conformance harness that compares Rust behavior against upstream Prosody and Jicofo as oracles. Expected results: reproducible conformance tests, documented protocol coverage, and an open, memory-safe Rust foundation that interoperates with existing open-standard clients.

## Amount requested
€20,000

## Budget breakdown
Requested: €20,000 over 6 months (approx. 440 hours of development).

1. Lead developer (Erfan Yousefifar): 440 hours × €35/hour = €15,400. Tasks: expand Colibri2/Jingle protocol models and byte-exact fixtures (M1); implement a minimal focus/XMPP control path against upstream oracles (M2); build the conformance harness and interop tests (M3); documentation, security follow-up and release packaging (M4). At ~18 hours/week for 24 weeks this covers the core engineering.
2. Independent protocol/XML security review: 30 hours × €50/hour = €1,500. Review parser attack surface, XML canonicalisation, and state-machine edge cases before release.
3. Test infrastructure and CI runners: €1,100. Reproducible Linux environments, upstream Prosody/Jicofo oracle runs, and fixture storage/CI minutes.
4. Community/standards travel: €1,500. One NGI Zero/NLnet community event or relevant open-standards meeting to present the conformance results and gather feedback.
5. Documentation, accessibility, and release packaging: €500. Diagrams, contributor docs, and release checks.

Total: €20,000. No overhead is requested.

## Comparison with other efforts
The upstream Jitsi stack is mature and widely deployed, but it is split across three runtimes: Java/Kotlin for Videobridge and Jicofo, and Lua/Prosody for XMPP. It is not a Rust project. Adjacent Rust efforts address parts of the problem: str0m is a Rust WebRTC/media library rather than a Jitsi server; xmpp-rs provides generic XMPP parsing rather than Jitsi's XMPP plugins; and there is, to our knowledge, no complete Rust reimplementation of the Jitsi control and media stack. Rather than compete with upstream Jitsi, jitsi-rust keeps Prosody and the Java components as behavioural oracles for conformance testing, and targets a single memory-safe workspace with static binaries. The approach is more thorough at the protocol-contract level: every upstream behaviour is inventoried and tied to fixtures before a crate claims it. We considered contributing to existing Rust media projects, but their abstractions do not cover Jitsi's Colibri2, focus, and XMPP control semantics, so a dedicated clean-room implementation with an explicit conformance oracle is the appropriate path.

## Technical challenges
The main challenges are (1) byte-exact protocol fidelity across Colibri2, Jingle, and XMPP stanzas, where namespace and attribute ordering can matter; (2) capturing reliable upstream fixtures and keeping them in sync with Jitsi releases; (3) designing clean Rust state machines for conference creation, membership, and media allocation without copying upstream's structure blindly; (4) interoperability with stock Jitsi clients, including WebRTC transport details; (5) keeping the project scoped to a testable M1 rather than attempting the full media stack at once; and (6) security review of XML and network-facing parsers. Mitigations: contract-first fixtures, automated oracle comparisons, small reviewable milestones, upstream issue tracking, and an independent pre-release security/XML review. The proposal funds only the control-plane and conformance work; full media/SFU parity remains a later milestone and is not claimed as a deliverable here.

## Ecosystem
The project depends on upstream Jitsi components (Apache-2.0) as behavioural references and test oracles, and on general Rust crates for async networking, XML parsing, and testing. Its ecosystem includes self-hosters, communication-infrastructure researchers, privacy-focused organisations, and developers who want a memory-safe, single-binary conferencing server with wire compatibility to existing Jitsi clients. To engage relevant actors I will publish the conformance report and fixtures in the public repository, open design issues for protocol coverage, present results at an NGI Zero/NLnet community event, and invite review from Jitsi maintainers, Rust networking developers, and the wider open-source conferencing community. Main users are operators and researchers who need an auditable, open-standards path to Jitsi-compatible infrastructure.

## Background
I am Erfan Yousefifar, an independent systems and AI engineer working in Rust and TypeScript. My public work includes jitsi-rust (contract-first protocol research, Colibri2 XML round-trip, byte-level fixtures), ultra-ralph (an open-source human-in-the-loop agent cockpit), sky (a local-first Rust/GPUI desktop copilot), persian-handwriting-ocr (reproducible evaluation), and contributions to the open-source EZcall project across call audio, encrypted recordings, LAN pairing, and Persian SMS anti-spam. I have experience writing protocol models, fixture-based tests, and documentation that other developers can run and audit. In line with NLnet's Generative AI policy, I disclose that pre-existing analysis and code in this repository include AI-generated material; all code and documentation funded by this grant will be written by humans and recorded as such.

## Other funding
No other funding sources. The project is currently unfunded and has received no prior NLnet or other institutional grants.

## AI disclosure
- Used generative AI in writing this proposal: Yes — DeepSeek V4.1 Flash via OpenCode, for drafting and editing; reviewed and approved by applicant.
- Codebase contains AI-generated code: Yes — pre-existing analysis records, documentation, and some code include coding-agent assistance. Funded deliverables will be human-written.
- AI prompt summary: Drafted proposal sections from the public README; applicant reviewed and approved the text.
- Codebase AI clarification: The budget does not fund AI-generated code; existing AI-assisted material is disclosed.

## Contact
Name: Erfan Yousefifar
Email: eyousefifar@gmail.com
Phone: +989034704227
Type of applicant: Individual
Country: Iran (Islamic Republic of)
