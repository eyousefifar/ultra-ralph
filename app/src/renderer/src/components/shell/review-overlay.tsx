import { observer } from 'mobx-react-lite'
import { RunReviewSheet } from '@/features/graph/run-review-sheet'
import { runStore } from '@/stores/run-store'
import type { TabId } from './tab-ids'

// Stays mounted for the whole review. `hidden` off Graph so the approval
// checkbox is not reset, and so the sheet is not visible on other surfaces.
export const ReviewOverlay = observer(function ReviewOverlay({
  active,
  onNavigate = () => {},
}: {
  active: TabId
  onNavigate?: (tab: TabId) => void
}) {
  if (!runStore.reviewOpen) return null
  return (
    <div className={active === 'graph' ? 'contents' : 'hidden'}>
      <RunReviewSheet
        onConfirm={() => runStore.confirmRun(onNavigate)}
        onCancel={() => runStore.cancelReview()}
      />
    </div>
  )
})
