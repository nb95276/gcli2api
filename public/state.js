const overlay = document.getElementById('busyOverlay');

export const appState = {
  manualBusy: false,
  manualMessage: '',
  serverBusy: false,
  serverMessage: '',
};

function refreshOverlay() {
  const message = appState.manualBusy
    ? appState.manualMessage
    : appState.serverBusy
      ? appState.serverMessage
      : '';
  if (message) {
    overlay.classList.add('visible');
    overlay.querySelector('[data-text]').textContent = message;
  } else {
    overlay.classList.remove('visible');
  }
}

export function setManualBusy(message) {
  appState.manualBusy = Boolean(message);
  appState.manualMessage = message ?? '';
  refreshOverlay();
}

export function setServerBusy(message) {
  appState.serverBusy = Boolean(message);
  appState.serverMessage = message ?? '';
  refreshOverlay();
}
