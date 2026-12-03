export function captureEdition() {
  return (
    typeof chrome !== 'undefined' &&
    chrome.runtime?.getManifest?.()?.version_name === 'ValRecall Capture'
  );
}
