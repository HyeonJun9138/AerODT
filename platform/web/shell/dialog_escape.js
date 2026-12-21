// Home and the loading cover sit over a map that may not have a workspace yet.
// Repeated native Escape can send a non-cancelable dialog cancel. With closedby="none"
// the current screen decides whether to go back, even if focus has left the dialog.
export function dialogEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  if (event.repeat) return;
  const dialog = event.currentTarget;
  // Keep the existing cancel listeners in order, including the domain picker's capture listener.
  if (dialog.requestClose) dialog.requestClose();
  else dialog.dispatchEvent(new Event('cancel', {cancelable: true}));
}
