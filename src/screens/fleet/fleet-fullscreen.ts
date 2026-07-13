type FullscreenDocument = Pick<Document, 'fullscreenElement' | 'addEventListener' | 'removeEventListener'>
type FullscreenElement = Pick<HTMLElement, 'requestFullscreen'>
type FocusTarget = Pick<HTMLElement, 'focus'>

export async function enterFleetFullscreen(
  element: FullscreenElement,
  trigger: FocusTarget,
  documentLike: FullscreenDocument = document,
) {
  const restoreFocus = () => {
    if (documentLike.fullscreenElement) return
    documentLike.removeEventListener('fullscreenchange', restoreFocus)
    trigger.focus()
  }

  documentLike.addEventListener('fullscreenchange', restoreFocus)
  try {
    await element.requestFullscreen()
  } catch (error) {
    documentLike.removeEventListener('fullscreenchange', restoreFocus)
    trigger.focus()
    throw error
  }
}
