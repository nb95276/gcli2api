import { setManualBusy, setServerBusy, appState } from './state.js';

const state = {
  accounts: [],
  authSessions: new Map(),
  modelGroups: [],
  availableModels: [],
  activeTab: 'accounts',
  stats: {
    items: [],
    lastUpdatedAt: null,
    isLoading: false,
    hasLoaded: false,
  },
};

const numberFormatter = new Intl.NumberFormat('zh-CN');

const blockingStatusStates = new Set([
  'auth_link',
  'verifying',
  'token_exchange',
  'project_scan',
  'api_enable',
  'provisioning',
  'repair',
]);

const accountsList = document.getElementById('accountsList');
const messageContainer = document.getElementById('messageContainer');
const accountCount = document.getElementById('accountCount');
const refreshBtn = document.getElementById('refreshBtn');
const globalImportBtn = document.getElementById('globalImportBtn');
const createAccountForm = document.getElementById('createAccountForm');
const modelGroupForm = document.getElementById('modelGroupForm');
const modelGroupList = document.getElementById('modelGroupList');
const modelGroupEmpty = document.getElementById('modelGroupEmpty');
const refreshGroupsBtn = document.getElementById('refreshGroupsBtn');
const tabButtons = document.querySelectorAll('[data-tab-target]');
const tabPanels = document.querySelectorAll('[data-tab-panel]');
const statsRefreshBtn = document.getElementById('statsRefreshBtn');
const statsUpdatedAt = document.getElementById('statsUpdatedAt');
const statsEmptyState = document.getElementById('statsEmptyState');
const statsSummary = document.getElementById('statsSummary');
const statsGrid = document.getElementById('statsGrid');
const createModelSelector = document.querySelector('[data-model-selector="create"]');
const createModelInput = document.querySelector('[data-model-input="create"]');

document.addEventListener('click', () => closeAllModelSelectPanels());

let modelListFetchPromise = null;
const modelSelectorPanels = new WeakMap();

refreshBtn.addEventListener('click', () => {
  if (appState.manualBusy) return;
  loadAccounts();
});

createAccountForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (appState.manualBusy) return;
  const formData = new FormData(createAccountForm);
  const label = formData.get('label').trim();
  const proxy = formData.get('proxy').trim();
  const payload = { label };
  if (proxy) payload.proxyUrl = proxy;

  try {
    setManualBusy('正在创建账号…');
    await request('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
    createAccountForm.reset();
    showMessage('success', '账号创建完成，请继续完成授权。');
    await loadAccounts();
  } catch (error) {
    showMessage('error', error.message);
  } finally {
    setManualBusy('');
  }
});

modelGroupForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (appState.manualBusy) return;
  try {
    await handleCreateModelGroup(new FormData(modelGroupForm));
  } catch (error) {
    if (error instanceof Error && error.message) {
      showMessage('error', error.message);
    }
  }
});

refreshGroupsBtn?.addEventListener('click', () => {
  if (appState.manualBusy) return;
  loadModelGroups(true);
});

modelGroupList?.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-group-action]');
  if (!button) return;
  const card = button.closest('[data-group-id]');
  if (!card) return;
  try {
    if (button.dataset.groupAction === 'save') {
      await handleSaveModelGroup(card);
    } else if (button.dataset.groupAction === 'delete') {
      await handleDeleteModelGroup(card);
    }
  } catch (error) {
    showMessage('error', (error && error.message) || '操作失败');
  }
});

globalImportBtn?.addEventListener('click', async () => {
  if (appState.manualBusy) return;
  try {
    await handleGlobalImport();
  } catch (error) {
    if (error instanceof Error && error.message) {
      showMessage('error', error.message);
    }
  }
});

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.tabTarget;
    if (tab) {
      setActiveTab(tab);
    }
  });
});

statsRefreshBtn?.addEventListener('click', () => {
  if (state.stats.isLoading) return;
  loadRequestStats(true);
});

accountsList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const card = button.closest('.account-card');
  const accountId = card?.dataset.accountId;
  if (!accountId) return;

  try {
    switch (button.dataset.action) {
      case 'start-auth':
        await handleStartAuth(accountId);
        break;
      case 'cancel-auth':
        state.authSessions.delete(accountId);
        renderAccounts();
        break;
      case 'copy-auth':
        await navigator.clipboard.writeText(state.authSessions.get(accountId)?.authUrl ?? '');
        showMessage('info', '授权链接已复制，请在干净的浏览器里打开。');
        break;
      case 'submit-callback':
        await handleCallbackSubmit(card, accountId);
        break;
      case 'save-proxy':
        await handleSaveProxy(card, accountId);
        break;
      case 'clear-proxy':
        await updateProxy(accountId, null);
        break;
      case 'save-project':
        await handleSaveProject(card, accountId);
        break;
      case 'clear-project':
        await updateProject(accountId, null);
        break;
      case 'save-tier':
        await handleSaveTier(card, accountId);
        break;
      case 'clear-tier':
        await updateTier(accountId, null);
        break;
      case 'delete-account':
        await handleDelete(accountId);
        break;
      case 'toggle-enabled':
        await handleToggleEnabled(accountId, button.dataset.enabled === 'true');
        break;
      case 'reset-health':
        await handleResetHealth(accountId);
        break;
      case 'repair-account':
        await handleRepair(accountId);
        break;
      case 'export-json':
        await handleExportJson(accountId, card?.dataset.accountLabel ?? '');
        break;
      case 'save-model-groups':
        await handleSaveAccountModelGroups(card, accountId);
        break;
      case 'clear-model-groups':
        await updateAccountModelGroups(accountId, []);
        break;
    }
  } catch (error) {
    showMessage('error', error.message);
  }
});

async function handleStartAuth(accountId) {
  if (appState.manualBusy) return;
  try {
    setManualBusy('正在生成授权链接…');
    const data = await request(`/api/accounts/${accountId}/auth/link`, { method: 'POST' });
    state.authSessions.set(accountId, data);
    renderAccounts();
    showMessage('info', '授权链接已生成，请在 15 分钟内完成登录并粘贴回调 URL。');
  } catch (error) {
    showMessage('error', error.message);
  } finally {
    setManualBusy('');
  }
}

async function handleCallbackSubmit(card, accountId) {
  if (appState.manualBusy) return;
  const textarea = card.querySelector('[data-callback-input]');
  if (!textarea?.value.trim()) {
    throw new Error('请粘贴完整的 OAuth 回调 URL');
  }
  const session = state.authSessions.get(accountId);
  if (!session) {
    throw new Error('会话已失效，请重新开始授权。');
  }
  try {
    setManualBusy('正在校验授权并写入 Token…');
    await request(`/api/accounts/${accountId}/auth/callback`, {
      method: 'POST',
      body: JSON.stringify({
        sessionId: session.sessionId,
        callbackUrl: textarea.value.trim(),
      }),
    });
    state.authSessions.delete(accountId);
    await loadAccounts();
    showMessage('success', '授权完成，Token 已写入数据库。');
  } finally {
    setManualBusy('');
  }
}

async function handleSaveProxy(card, accountId) {
  const input = card.querySelector('[data-proxy-input]');
  if (!input) return;
  await updateProxy(accountId, input.value.trim() || null);
}

async function updateProxy(accountId, proxyUrl) {
  if (appState.manualBusy) return;
  setManualBusy('正在保存代理设置…');
  try {
    await request(`/api/accounts/${accountId}/proxy`, {
      method: 'PATCH',
      body: JSON.stringify({ proxyUrl }),
    });
    await loadAccounts();
    showMessage('success', '代理设置已更新。');
  } finally {
    setManualBusy('');
  }
}

async function handleDelete(accountId) {
  if (appState.manualBusy) return;
  const confirmed = window.confirm('确定要删除该账号吗？此操作不可恢复。');
  if (!confirmed) return;
  try {
    setManualBusy('正在删除账号…');
    await request(`/api/accounts/${accountId}`, { method: 'DELETE' });
    state.authSessions.delete(accountId);
    await loadAccounts();
    showMessage('success', '账号已删除。');
  } finally {
    setManualBusy('');
  }
}

async function handleToggleEnabled(accountId, enabled) {
  if (appState.manualBusy) return;
  try {
    setManualBusy(enabled ? '正在启用该账号…' : '正在禁用该账号…');
    await updateAccountState(accountId, { enabled });
    await loadAccounts();
    showMessage('success', enabled ? '账号已启用' : '账号已禁用');
  } finally {
    setManualBusy('');
  }
}

async function handleResetHealth(accountId) {
  if (appState.manualBusy) return;
  try {
    setManualBusy('正在清除错误状态…');
    await updateAccountState(accountId, { resetHealth: true });
    await loadAccounts();
    showMessage('success', '错误状态已清除，如无异常会重新参与调度。');
  } finally {
    setManualBusy('');
  }
}

async function handleRepair(accountId) {
  if (appState.manualBusy) return;
  try {
    setManualBusy('正在修复该账号的权限和服务…');
    await request(`/api/accounts/${accountId}/auth/repair`, { method: 'POST' });
    await loadAccounts();
    showMessage('success', '修复流程完成，如仍有错误请查看状态提示。');
  } finally {
    setManualBusy('');
  }
}



async function handleGlobalImport() {
  const file = await selectJsonFile();
  if (!file) return;
  let payload;
  try {
    const text = await file.text();
    payload = JSON.parse(text);
  } catch {
    throw new Error('JSON 文件格式不正确，请检查文件内容。');
  }
  const suggestedLabel = inferLabelFromJson(payload, file.name);
  const inputLabel = window.prompt('输入要导入的账号标签（必填）', suggestedLabel ?? '');
  if (inputLabel === null) {
    return;
  }
  const label = inputLabel.trim();
  if (!label) {
    throw new Error('账号标签不能为空。');
  }
  const proxyInput = window.prompt(
    '可选：填写代理地址 (http:// 或 socks5://)，留空则跳过。',
    '',
  );
  const proxyUrl = proxyInput?.trim() || undefined;

  setManualBusy('正在创建账号并导入 JSON，请稍候…');
  try {
    const createPayload = proxyUrl ? { label, proxyUrl } : { label };
    const account = await request('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(createPayload),
    });
    await request(`/api/accounts/${account.id}/credentials/import`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const projectId = inferProjectIdFromJson(payload);
    if (projectId) {
      try {
        await request(`/api/accounts/${account.id}/project`, {
          method: 'PATCH',
          body: JSON.stringify({ projectId }),
        });
      } catch (error) {
        console.warn('Failed to apply project id from JSON', error);
      }
    }
    await loadAccounts();
    showMessage('success', `账号 ${label} 已创建并导入 JSON，记得完成授权流程。`);
  } finally {
    setManualBusy('');
  }
}

async function handleExportJson(accountId, label) {
  if (appState.manualBusy) return;
  try {
    setManualBusy('正在导出 JSON ...');
    const payload = await request(`/api/accounts/${accountId}/credentials/export`);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = buildCredentialFilename(label, accountId);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    showMessage('success', 'JSON 已下载，请在浏览器下载目录查看。');
  } finally {
    setManualBusy('');
  }
}

async function handleCreateModelGroup(formData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) {
    throw new Error('分组名称不能为空。');
  }
  const descriptionRaw = String(formData.get('description') ?? '').trim();
  const models = parseModelList(createModelInput?.value ?? '');
  if (!models.length) {
    throw new Error('请至少选择一个模型。');
  }
  setManualBusy('正在创建模型分组…');
  try {
    await request('/api/model-groups', {
      method: 'POST',
      body: JSON.stringify({
        name,
        description: descriptionRaw || null,
        models,
      }),
    });
    modelGroupForm?.reset();
    if (createModelInput) {
      createModelInput.value = '';
    }
    hydrateModelSelectors(document);
    await loadModelGroups();
    await loadAccounts();
    showMessage('success', '模型分组已创建。');
  } finally {
    setManualBusy('');
  }
}

async function handleSaveModelGroup(card) {
  if (appState.manualBusy) return;
  const id = card.dataset.groupId;
  if (!id) {
    throw new Error('未找到分组 ID。');
  }
  const nameInput = card.querySelector('[data-group-name]');
  const descInput = card.querySelector('[data-group-desc]');
  const modelsInput = card.querySelector('[data-group-models]');
  if (!(nameInput && modelsInput)) {
    throw new Error('分组表单无效。');
  }
  const name = nameInput.value.trim();
  if (!name) {
    throw new Error('分组名称不能为空。');
  }
  const description = descInput?.value.trim() ?? '';
  const models = parseModelList(modelsInput.value);
  if (!models.length) {
    throw new Error('请至少选择一个模型。');
  }
  setManualBusy('正在更新模型分组…');
  try {
    await request(`/api/model-groups/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name,
        description: description || null,
        models,
      }),
    });
    await loadModelGroups();
    await loadAccounts();
    showMessage('success', '模型分组已更新。');
  } finally {
    setManualBusy('');
  }
}

async function handleDeleteModelGroup(card) {
  if (appState.manualBusy) return;
  const id = card.dataset.groupId;
  if (!id) return;
  const confirmed = window.confirm('确定要删除该模型分组吗？其所关联的账号将解除限制。');
  if (!confirmed) return;
  setManualBusy('正在删除模型分组…');
  try {
    await request(`/api/model-groups/${id}`, { method: 'DELETE' });
    await loadModelGroups();
    await loadAccounts();
    showMessage('success', '模型分组已删除。');
  } finally {
    setManualBusy('');
  }
}



async function updateAccountState(accountId, payload) {
  await request(`/api/accounts/${accountId}/state`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

async function loadAvailableModels(force = false) {
  if (!force && state.availableModels.length) {
    return;
  }
  if (!force && modelListFetchPromise) {
    await modelListFetchPromise;
    return;
  }
  const fetchPromise = (async () => {
    try {
      const models = await request('/api/models');
      state.availableModels = Array.isArray(models) ? models : [];
      hydrateModelSelectors(document);
    } finally {
      if (modelListFetchPromise === fetchPromise) {
        modelListFetchPromise = null;
      }
    }
  })();
  modelListFetchPromise = fetchPromise;
  if (!state.availableModels.length) {
    hydrateModelSelectors(document);
  }
  await fetchPromise;
}

async function loadModelGroups(forceModels = false) {
  try {
    if (forceModels) {
      await loadAvailableModels(true);
    } else {
      await loadAvailableModels();
    }
    const groups = await request('/api/model-groups');
    state.modelGroups = Array.isArray(groups) ? groups : [];
    renderModelGroups();
    renderAccounts();
  } catch (error) {
    showMessage('error', error.message);
  }
}

function renderModelGroups() {
  if (!modelGroupList || !modelGroupEmpty) return;
  const groups = state.modelGroups ?? [];
  if (!groups.length) {
    modelGroupEmpty.removeAttribute('hidden');
    modelGroupList.innerHTML = '';
    return;
  }
  modelGroupEmpty.setAttribute('hidden', 'true');
  modelGroupList.innerHTML = groups.map(renderModelGroupCard).join('');
  hydrateModelSelectors(modelGroupList);
}

function hydrateModelSelectors(root = document) {
  const scope =
    root && typeof root.querySelectorAll === 'function' ? root : document;
  const elements = scope.querySelectorAll('[data-model-selector]');
  if (!elements.length) {
    return;
  }
  const models = state.availableModels ?? [];
  elements.forEach((element) => {
    const inputRef = element.getAttribute('data-input-ref');
    if (!inputRef) return;
    const hidden = findModelSelectorInput(inputRef, scope);
    if (!hidden) return;
    buildModelSelector(element, hidden, models);
  });
}

function findModelSelectorInput(inputRef, scope) {
  const selector = `[data-model-input="${inputRef}"]`;
  if (scope && typeof scope.querySelector === 'function') {
    const scoped = scope.querySelector(selector);
    if (scoped) {
      return scoped;
    }
  }
  return document.querySelector(selector);
}

function buildModelSelector(element, hidden, models) {
  element.classList.remove('open');
  element.innerHTML = '';
  if (!models.length) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'model-select-trigger';
    trigger.disabled = true;
    trigger.textContent = modelListFetchPromise
      ? '正在加载模型…'
      : '暂无可用模型';
    element.classList.add('disabled');
    modelSelectorPanels.delete(element);
    element.appendChild(trigger);
    return;
  }
  element.classList.remove('disabled');

  const initialSelection = parseModelList(hidden.value);
  const orderedModels = [...initialSelection];
  const completeModelList = [...models];
  initialSelection.forEach((model) => {
    if (!completeModelList.includes(model)) {
      completeModelList.push(model);
    }
  });
  completeModelList.forEach((model) => {
    if (!orderedModels.includes(model)) {
      orderedModels.push(model);
    }
  });
  const selected = new Set(initialSelection);
  const availableSet = new Set(models);

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'model-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = document.createElement('span');
  label.className = 'model-select-label';
  trigger.appendChild(label);
  const caret = document.createElement('span');
  caret.className = 'model-select-caret';
  caret.textContent = '▾';
  trigger.appendChild(caret);

  const panel = document.createElement('div');
  panel.className = 'model-select-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'listbox');
  panel.tabIndex = -1;
  modelSelectorPanels.set(element, panel);

  const actions = document.createElement('div');
  actions.className = 'model-select-actions';
  const selectAllBtn = document.createElement('button');
  selectAllBtn.type = 'button';
  selectAllBtn.textContent = '全选';
  selectAllBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    completeModelList.forEach((model) => selected.add(model));
    optionInputs.forEach((checkbox) => {
      checkbox.checked = true;
    });
    syncSelected();
  });
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.textContent = '清空';
  clearBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    selected.clear();
    optionInputs.forEach((checkbox) => {
      checkbox.checked = false;
    });
    syncSelected();
  });
  actions.appendChild(selectAllBtn);
  actions.appendChild(clearBtn);

  const options = document.createElement('div');
  options.className = 'model-select-options';
  const optionInputs = [];

  completeModelList.forEach((model) => {
    const option = document.createElement('label');
    option.className = 'model-select-option';
    if (!availableSet.has(model)) {
      option.classList.add('model-select-option-legacy');
    }
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = model;
    checkbox.checked = selected.has(model);
    checkbox.addEventListener('change', (event) => {
      event.stopPropagation();
      if (checkbox.checked) {
        selected.add(model);
      } else {
        selected.delete(model);
      }
      syncSelected();
    });
    const text = document.createElement('span');
    text.textContent = model;
    option.appendChild(checkbox);
    option.appendChild(text);
    if (!availableSet.has(model)) {
      const tag = document.createElement('span');
      tag.className = 'model-select-tag';
      tag.textContent = '旧';
      option.appendChild(tag);
    }
    optionInputs.push(checkbox);
    options.appendChild(option);
  });

  const footer = document.createElement('div');
  footer.className = 'model-select-footer';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.textContent = '完成';
  doneBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeAllModelSelectPanels();
  });
  footer.appendChild(doneBtn);

  panel.appendChild(actions);
  panel.appendChild(options);
  panel.appendChild(footer);

  const syncSelected = () => {
    const ordered = orderedModels.filter((model) => selected.has(model));
    hidden.value = ordered.join(',');
    updateModelSelectSummary(label, ordered);
    trigger.classList.toggle('has-selection', ordered.length > 0);
    trigger.title = ordered.length ? ordered.join(', ') : '请选择模型';
  };

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const isOpen = element.classList.contains('open');
    if (isOpen) {
      closeAllModelSelectPanels();
    } else {
      closeAllModelSelectPanels(element);
      element.classList.add('open');
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      setTimeout(() => {
        try {
          panel.focus({ preventScroll: true });
        } catch {
          panel.focus();
        }
      }, 0);
    }
  });

  panel.addEventListener('click', (event) => {
    event.stopPropagation();
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeAllModelSelectPanels();
    }
  });

  element.appendChild(trigger);
  element.appendChild(panel);

  syncSelected();
}

function updateModelSelectSummary(labelEl, selection) {
  if (!selection.length) {
    labelEl.textContent = '请选择模型';
    return;
  }
  labelEl.textContent = `${selection.length} 个模型`;
}

function closeAllModelSelectPanels(except) {
  const selectors = document.querySelectorAll('[data-model-selector].open');
  selectors.forEach((selector) => {
    if (except && selector === except) {
      return;
    }
    selector.classList.remove('open');
    const panel = modelSelectorPanels.get(selector);
    if (panel) {
      panel.hidden = true;
    }
    const trigger = selector.querySelector('.model-select-trigger');
    trigger?.setAttribute('aria-expanded', 'false');
  });
}

async function loadAccounts() {
  try {
    const accounts = await request('/api/accounts');
    state.accounts = accounts;
    accountCount.textContent = `${accounts.length} 个账号`;
    renderAccounts();
    syncServerBusyState();
  } catch (error) {
    showMessage('error', error.message);
  }
}

function setActiveTab(tab) {
  if (!tab) return;
  const shouldLoadStats = tab === 'stats';
  state.activeTab = tab;
  tabButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.tabTarget === tab);
  });
  tabPanels.forEach((panel) => {
    if (panel.dataset.tabPanel === tab) {
      panel.removeAttribute('hidden');
    } else {
      panel.setAttribute('hidden', 'true');
    }
  });
  if (shouldLoadStats && !state.stats.hasLoaded && !state.stats.isLoading) {
    loadRequestStats(true);
  } else if (shouldLoadStats) {
    renderStats();
  }
}

async function loadRequestStats(showErrors = false) {
  if (state.stats.isLoading) return;
  state.stats.isLoading = true;
  if (statsRefreshBtn) {
    statsRefreshBtn.disabled = true;
  }
  try {
    const stats = await request('/api/stats/requests');
    if (Array.isArray(stats)) {
      state.stats.items = stats;
    } else {
      state.stats.items = [];
    }
    state.stats.lastUpdatedAt = new Date();
    state.stats.hasLoaded = true;
    renderStats();
  } catch (error) {
    if (showErrors) {
      showMessage('error', error.message);
    }
  } finally {
    state.stats.isLoading = false;
    if (statsRefreshBtn) {
      statsRefreshBtn.disabled = false;
    }
  }
}

function renderStats() {
  if (!statsUpdatedAt) return;
  const lastUpdated = state.stats.lastUpdatedAt;
  statsUpdatedAt.textContent = lastUpdated
    ? `数据更新于 ${formatTimestamp(lastUpdated)}`
    : '尚未加载';

  const items = Array.isArray(state.stats.items) ? state.stats.items : [];
  if (!items.length) {
    statsEmptyState?.removeAttribute('hidden');
    statsSummary?.setAttribute('hidden', 'true');
    statsGrid?.setAttribute('hidden', 'true');
    if (statsSummary) statsSummary.innerHTML = '';
    if (statsGrid) statsGrid.innerHTML = '';
    return;
  }

  statsEmptyState?.setAttribute('hidden', 'true');
  statsSummary?.removeAttribute('hidden');
  statsGrid?.removeAttribute('hidden');
  if (statsSummary) {
    statsSummary.innerHTML = renderStatsSummary(items);
  }
  if (statsGrid) {
    statsGrid.innerHTML = renderStatsGrid(items);
  }
}

function renderStatsSummary(items) {
  let totalCount = 0;
  let totalDayCount = 0;
  let totalSuccess = 0;
  const accountIds = new Set();
  const modelTotals = new Map();
  for (const item of items) {
    const total = toNumber(item.totalCount ?? item.total_count);
    const day = toNumber(item.lastDayCount ?? item.last_day_count);
    const success = toNumber(item.successCount ?? item.success_count);
    totalCount += total;
    totalDayCount += day;
    totalSuccess += success;
    const accountId = item.accountId ?? item.account_id;
    if (accountId) {
      accountIds.add(accountId);
    }
    const model = item.model ?? item.modelName ?? '未知模型';
    modelTotals.set(model, (modelTotals.get(model) ?? 0) + total);
  }
  const successRate = totalCount > 0 ? totalSuccess / totalCount : 0;
  let topModelName = '暂无数据';
  let topModelShare = '暂无数据';
  if (modelTotals.size) {
    let topModel = '';
    let topValue = 0;
    for (const [model, value] of modelTotals.entries()) {
      if (value > topValue) {
        topModel = model;
        topValue = value;
      }
    }
    topModelName = topModel || '未知模型';
    topModelShare =
      totalCount > 0 ? `占比 ${valueToPercent(topValue / totalCount)}` : '暂无数据';
  }
  const activeAccounts = state.accounts.length;
  const cards = [
    {
      label: '总请求数',
      value: formatCount(totalCount),
      sub: `24 小时：${formatCount(totalDayCount)}`,
    },
    {
      label: '成功率',
      value: valueToPercent(successRate),
      sub: `成功 ${formatCount(totalSuccess)}`,
    },
    {
      label: '活跃账户',
      value: formatCount(accountIds.size),
      sub: `总账户 ${formatCount(activeAccounts)}`,
    },
    {
      label: '热门模型',
      value: escapeHtml(topModelName),
      sub: topModelShare,
    },
  ];
  return cards
    .map(
      (card) => `
      <div class="stats-summary-card">
        <div class="summary-label">${card.label}</div>
        <div class="summary-value">${card.value}</div>
        <div class="summary-sub">${card.sub}</div>
      </div>
    `,
    )
    .join('');
}

function renderStatsGrid(items) {
  const accounts = buildAccountStats(items);
  if (!accounts.length) {
    return '<div class="stats-empty">暂无可用的请求记录</div>';
  }
  return accounts
    .sort((a, b) => b.totalCount - a.totalCount)
    .map(renderStatsCard)
    .join('');
}

function buildAccountStats(items) {
  const map = new Map();
  for (const item of items) {
    const accountId = item.accountId ?? item.account_id;
    if (!accountId) continue;
    let entry = map.get(accountId);
    if (!entry) {
      entry = {
        accountId,
        accountLabel: item.accountLabel ?? item.account_label ?? '未知账户',
        accountEmail: item.accountEmail ?? item.account_email ?? null,
        totalCount: 0,
        lastDayCount: 0,
        lastHourCount: 0,
        successCount: 0,
        lastRequestAt: item.lastRequestAt ?? item.last_request_at ?? null,
        models: [],
      };
      map.set(accountId, entry);
    }
    const total = toNumber(item.totalCount ?? item.total_count);
    const day = toNumber(item.lastDayCount ?? item.last_day_count);
    const hour = toNumber(item.lastHourCount ?? item.last_hour_count);
    const success = toNumber(item.successCount ?? item.success_count);
    entry.totalCount += total;
    entry.lastDayCount += day;
    entry.lastHourCount += hour;
    entry.successCount += success;
    const lastRequest = item.lastRequestAt ?? item.last_request_at;
    if (
      lastRequest &&
      (!entry.lastRequestAt ||
        new Date(lastRequest).getTime() > new Date(entry.lastRequestAt).getTime())
    ) {
      entry.lastRequestAt = lastRequest;
    }
    entry.models.push({
      model: item.model ?? '未指定',
      totalCount: total,
      lastHourCount: hour,
      successCount: success,
    });
  }
  return Array.from(map.values());
}

function renderStatsCard(entry) {
  const successRate =
    entry.totalCount > 0 ? entry.successCount / entry.totalCount : 0;
  const modelRows = entry.models
    .sort((a, b) => b.totalCount - a.totalCount)
    .slice(0, 4)
    .map((model) => {
      const modelSuccess =
        model.totalCount > 0 ? model.successCount / model.totalCount : 0;
      return `
        <div class="model-row">
          <div class="model-row-header">
            <div>${escapeHtml(model.model)}</div>
            <div>${valueToPercent(modelSuccess)}</div>
          </div>
          <div class="model-row-metrics">
            <span>总数 ${formatCount(model.totalCount)}</span>
            <span>1 小时 ${formatCount(model.lastHourCount)}</span>
          </div>
        </div>
      `;
    })
    .join('');
  const modelsBlock =
    modelRows || '<div class="stats-empty">暂无模型数据</div>';
  return `
    <div class="stats-card">
      <div class="stats-card-header">
        <div>
          <div class="stats-card-title">${escapeHtml(entry.accountLabel)}</div>
          ${
            entry.accountEmail
              ? `<div class="stats-card-subtitle">${escapeHtml(entry.accountEmail)}</div>`
              : ''
          }
        </div>
        <div class="stats-pill">${valueToPercent(successRate)}</div>
      </div>
      <div class="stats-card-metrics">
        <div class="stat-metric">
          <div class="stat-label">总请求</div>
          <div class="stat-value">${formatCount(entry.totalCount)}</div>
        </div>
        <div class="stat-metric">
          <div class="stat-label">24 小时</div>
          <div class="stat-value">${formatCount(entry.lastDayCount)}</div>
        </div>
        <div class="stat-metric">
          <div class="stat-label">1 小时</div>
          <div class="stat-value">${formatCount(entry.lastHourCount)}</div>
        </div>
      </div>
      <div class="stats-models">
        ${modelsBlock}
      </div>
      <div class="stats-more">
        最近请求：${
          entry.lastRequestAt ? formatTimestamp(entry.lastRequestAt) : '—'
        }
      </div>
    </div>
  `;
}

function toNumber(value) {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return num;
}

function valueToPercent(value) {
  const amount = Number.isFinite(value) ? value : 0;
  const clamped = Math.max(0, Math.min(1, amount));
  return `${(clamped * 100).toFixed(1)}%`;
}

function formatCount(value) {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) {
    return '0';
  }
  return numberFormatter.format(num);
}

function renderAccounts() {
  if (!state.accounts.length) {
    accountsList.innerHTML =
      '<div class="message info">暂无账号，请先创建并完成授权。</div>';
    return;
  }
  accountsList.innerHTML = state.accounts.map(renderAccountCard).join('');
}

function renderAccountCard(account) {
  const label = escapeHtml(account.label);
  const email = escapeHtml(account.userEmail ?? '未获取');
  const tier = escapeHtml(account.userTier ?? '未知');
  const tierPreferenceValue = account.tierPreference ?? '';
  const tierPreferenceLabel = tierPreferenceValue
    ? escapeHtml(tierPreferenceValue)
    : 'auto';
  const tierSelectOptions = [
    { value: '', label: '自动' },
    { value: 'free-tier', label: '免费套餐' },
    { value: 'standard-tier', label: '标准套餐' },
    { value: 'legacy-tier', label: '旧套餐' },
  ]
    .map((option) => {
      const selected = option.value === tierPreferenceValue ? ' selected' : '';
      return `<option value="${escapeHtml(option.value)}"${selected}>${option.label}</option>`;
    })
    .join('');
  const project = escapeHtml(account.projectId ?? '未写入');
  const accountId = escapeHtml(account.id);
  const proxyValue = escapeHtml(account.proxyUrl ?? '');
  const desiredProject = escapeHtml(account.desiredProjectId ?? '');
  const quotaMetric = account.quotaMetric ?? account.quota_metric ?? null;
  const quotaLimitValue =
    account.quotaLimit ??
    (account.quota_limit != null ? Number(account.quota_limit) : null);
  const quotaResetsAtValue =
    account.quotaResetsAt ?? account.quota_resets_at ?? null;
  const assignedGroups =
    Array.isArray(account.modelGroups) && account.modelGroups.length
      ? account.modelGroups
      : Array.isArray(account.model_groups)
        ? account.model_groups
        : [];
  const assignedGroupIds = new Set(assignedGroups.map((group) => group.id));
  const availableGroups = state.modelGroups ?? [];
  const hasRestrictions = assignedGroupIds.size > 0;
  const allowedModels = hasRestrictions
    ? Array.from(
        new Set(
          assignedGroups
            .map((group) => group.models ?? [])
            .flat()
            .filter(Boolean),
        ),
      )
    : [];
  const allowedModelPreview = allowedModels.slice(0, 5);
  const allowedModelOverflow =
    allowedModels.length > allowedModelPreview.length
      ? `<span class="model-chip muted">+${allowedModels.length - allowedModelPreview.length}</span>`
      : '';
  const allowedModelBlock = hasRestrictions
    ? `<div class="model-tag-list">
        ${allowedModelPreview
          .map((model) => `<span class="model-chip">${escapeHtml(model)}</span>`)
          .join('')}
        ${allowedModelOverflow}
      </div>`
    : '';

  let statusClass = 'online';
  let statusText = '可用';
  if (!account.hasToken) {
    statusClass = 'offline';
    statusText = '未授权';
  } else if (!account.isEnabled) {
    statusClass = 'offline';
    statusText = '已禁用';
  } else if (!account.isHealthy) {
    statusClass = 'error';
    statusText = '异常 · 已暂停';
  }

  const authSession = state.authSessions.get(account.id);
  const expiresText = account.tokenExpiresAt
    ? `Token 有效期：${formatRelativeTime(account.tokenExpiresAt)}`
    : '尚未检测到 token';

  const errorBlock = account.lastErrorMessage
    ? `<div class="status-note error">最近错误 ${account.lastErrorCode ?? 'unknown'}：
        ${escapeHtml(account.lastErrorMessage)}
        ${account.lastErrorAt ? ` · ${formatTimestamp(account.lastErrorAt)}` : ''}
      </div>`
    : '';

  const quotaNoteParts = [];
  if (quotaMetric) {
    quotaNoteParts.push(`配额：${escapeHtml(quotaMetric)}`);
  }
  if (quotaLimitValue != null && Number.isFinite(Number(quotaLimitValue))) {
    quotaNoteParts.push(`上限：${Number(quotaLimitValue)}`);
  }
  if (quotaResetsAtValue) {
    quotaNoteParts.push(`预计重置：${formatTimestamp(quotaResetsAtValue)}`);
  }
  const quotaBlock =
    quotaNoteParts.length > 0
      ? `<div class="status-note">${quotaNoteParts.join(' · ')}</div>`
      : '';

  const toggleButton = account.isEnabled
    ? `<button class="btn-ghost" data-action="toggle-enabled" data-enabled="false">禁用调度</button>`
    : `<button class="btn-ghost" data-action="toggle-enabled" data-enabled="true">启用调度</button>`;
  const resetButton = !account.isHealthy
    ? `<button class="btn-ghost" data-action="reset-health">清除错误</button>`
    : '';
  const repairButton = account.hasToken
    ? `<button class="btn-ghost" data-action="repair-account">修复授权</button>`
    : '';
  const exportButton = account.hasToken
    ? `<button class="btn-ghost" data-action="export-json">导出 JSON</button>`
    : '';
  const statusBlock =
    account.statusState && account.statusState !== 'idle'
      ? `<div class="status-note">${escapeHtml(
          account.statusMessage ?? `账户正在执行 ${account.statusState}`,
        )}${
          account.statusUpdatedAt
            ? ` · ${formatTimestamp(account.statusUpdatedAt)}`
            : ''
        }</div>`
      : '';

  const modelAccessBlock = `
    <div class="status-note">
      模型权限：
      ${
        hasRestrictions
          ? `<div class="model-tag-list">
              ${assignedGroups
                .map(
                  (group) =>
                    `<span class="model-chip accent">${escapeHtml(group.name)}</span>`,
                )
                .join('')}
            </div>
            ${allowedModelBlock || ''}
            <div class="checkbox-hint">只会调度以上分组内的模型</div>`
          : '<span class="model-chip muted">未分配分组，仅可使用未分组的模型</span>'
      }
    </div>
  `;

  const groupCheckboxContent =
    availableGroups.length === 0
      ? '<div class="checkbox-hint">尚未创建模型分组，请先在上方面板里创建。</div>'
      : availableGroups
          .map((group) => {
            const checked = assignedGroupIds.has(group.id) ? ' checked' : '';
            const modelsPreview = Array.isArray(group.models)
              ? group.models.slice(0, 3)
              : [];
            const modelsHint = modelsPreview.length
              ? ` · ${modelsPreview.map((model) => escapeHtml(model)).join(', ')}`
              : '';
            const extraCount =
              group.models && group.models.length > modelsPreview.length
                ? ` 等 ${group.models.length} 个模型`
                : '';
            return `
              <label class="group-checkbox">
                <span class="checkbox-row">
                  <input type="checkbox" value="${escapeHtml(group.id)}" data-group-checkbox${checked} />
                  ${escapeHtml(group.name)}
                </span>
                <span class="checkbox-hint">
                  ${group.models?.length ?? 0} 个模型${modelsHint}${extraCount}
                </span>
              </label>
            `;
          })
          .join('');

  const groupControlsBlock = `
    <div class="proxy-controls">
      <div class="input-field">
        <label>限制模型分组</label>
        <div class="group-checkboxes" data-group-list>
          ${groupCheckboxContent}
        </div>
      </div>
      <button class="btn-ghost" data-action="save-model-groups"${
        availableGroups.length === 0 ? ' disabled' : ''
      }>保存</button>
      <button class="btn-ghost" data-action="clear-model-groups"${
        availableGroups.length === 0 ? ' disabled' : ''
      }>清空</button>
    </div>
  `;

  return `
    <div class="account-card" data-account-id="${accountId}" data-account-label="${label}">
      <div class="account-header">
        <div>
          <div class="account-title">
            <div style="font-size:18px;font-weight:500">${label}</div>
            <span class="status-pill ${statusClass}">${statusText}</span>
          </div>
          <div class="account-meta">
            <span>ID: ${accountId}</span>
            <span>邮箱: ${email}</span>
            <span>等级: ${tier}</span>
            <span>首选等级: ${tierPreferenceLabel}</span>
            <span>项目: ${project}</span>
            <span>${expiresText}</span>
          </div>
          ${modelAccessBlock}
          ${errorBlock}
          ${statusBlock}
          ${quotaBlock}
        </div>
        <div class="account-actions">
          <button class="btn-primary" data-action="start-auth">开始授权</button>
          ${toggleButton}
          ${resetButton}
          ${repairButton}
          ${exportButton}
          <button class="btn-danger" data-action="delete-account">删除</button>
        </div>
      </div>

      <details class="advanced-controls">
        <summary>代理地址 / GCP 项目设置 / 模型范围</summary>
        <div class="advanced-content">
          <div class="proxy-controls">
            <div class="input-field">
              <label>代理地址</label>
              <input data-proxy-input placeholder="http:// 或 socks5:// 开头" value="${proxyValue}" />
            </div>
            <button class="btn-ghost" data-action="save-proxy">保存</button>
            <button class="btn-ghost" data-action="clear-proxy">清除</button>
          </div>

          <div class="proxy-controls">
            <div class="input-field">
              <label>指定 GCP 项目（可选）</label>
              <input data-project-input placeholder="例如 my-gcp-project" value="${desiredProject}" />
            </div>
            <button class="btn-ghost" data-action="save-project">保存</button>
            <button class="btn-ghost" data-action="clear-project">清除</button>
          </div>

          <div class="proxy-controls">
            <div class="input-field">
              <label>首选等级</label>
              <select data-tier-select>
                ${tierSelectOptions}
              </select>
            </div>
            <button class="btn-ghost" data-action="save-tier">保存</button>
            <button class="btn-ghost" data-action="clear-tier">清除</button>
          </div>

          ${groupControlsBlock}
        </div>
      </details>

      ${authSession ? renderAuthDrawer(authSession) : ''}
    </div>
  `;
}

function renderAuthDrawer(session) {
  const sessionId = escapeHtml(session.sessionId);
  const authUrl = escapeHtml(session.authUrl);
  return `
    <div class="auth-drawer">
      <div class="account-meta">Session ID: ${sessionId}</div>
      <div class="auth-url">${authUrl}</div>
      <div class="account-actions" style="margin:12px 0">
        <button class="btn-primary" data-action="copy-auth">复制链接</button>
        <button class="btn-ghost" data-action="cancel-auth">取消</button>
      </div>
      <div class="steps">
        <div class="step">步骤 1：在干净浏览器中打开上方链接并完成登录。</div>
        <div class="step">步骤 2：复制浏览器地址栏中的回调 URL 并粘贴到下方。</div>
      </div>
      <div class="input-field" style="margin-top:14px">
        <label>回调 URL</label>
        <textarea rows="3" placeholder="https://localhost:51732/oauth2callback?code=..." data-callback-input></textarea>
      </div>
      <div class="account-actions" style="margin-top:10px">
        <button class="btn-primary" data-action="submit-callback">提交回调</button>
      </div>
    </div>
  `;
}


function renderModelGroupCard(group) {
  const name = escapeHtml(group.name ?? '');
  const descriptionValue = escapeHtml(group.description ?? '');
  const models = Array.isArray(group.models) ? group.models : [];
  const chips = models
    .slice(0, 6)
    .map((model) => `<span class="model-chip">${escapeHtml(model)}</span>`)
    .join('');
  const extra =
    models.length > 6
      ? `<span class="model-chip muted">+${models.length - 6}</span>`
      : '';
  const inputRef = `group-${group.id}`;
  const safeInputRef = escapeHtml(inputRef);
  const modelInputValue = escapeHtml(models.join(','));
  return `
    <div class="model-group-card" data-group-id="${escapeHtml(group.id)}">
      <div class="model-group-header">
        <div>
          <div class="account-title">
            <div style="font-size:16px;font-weight:600">${name}</div>
            <span class="model-chip accent">${models.length} 个模型</span>
          </div>
          <div class="model-tag-list">
            ${chips}${extra}
          </div>
        </div>
        <div class="account-actions">
          <button type="button" class="btn-ghost" data-group-action="save">保存</button>
          <button type="button" class="btn-danger" data-group-action="delete">删除</button>
        </div>
      </div>
      <details class="advanced-controls group-advanced">
        <summary>配置详情</summary>
        <div class="model-group-body">
          <div class="input-field">
            <label>名称</label>
            <input data-group-name value="${name}" />
          </div>
          <div class="input-field">
            <label>描述</label>
            <input data-group-desc value="${descriptionValue}" placeholder="可选" />
          </div>
          <div class="input-field">
            <label>模型列表</label>
            <div class="model-select" data-model-selector data-input-ref="${safeInputRef}"></div>
            <input type="hidden" data-model-input="${safeInputRef}" data-group-models value="${modelInputValue}" />
            <div class="field-hint">勾选要包含的模型，可多选</div>
          </div>
        </div>
      </details>
    </div>
  `;
}

function parseModelList(rawValue) {
  if (Array.isArray(rawValue)) {
    return rawValue
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean);
  }
  if (rawValue == null) return [];
  const textValue = String(rawValue ?? '').replace(/\r/g, '\n').trim();
  if (!textValue) return [];
  const segments = textValue.split(/[\n,，;；]+/);
  const normalized = [];
  const seen = new Set();
  for (const segment of segments) {
    const parts = segment
      .split(/\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    for (const part of parts) {
      let model = part;
      if (model.startsWith('models/')) {
        model = model.slice('models/'.length);
      }
      if (!model) continue;
      const key = model.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push(model);
    }
  }
  return normalized;
}

async function handleSaveAccountModelGroups(card, accountId) {
  const checkboxes = card.querySelectorAll('[data-group-checkbox]');
  const selected = Array.from(checkboxes)
    .filter((input) => input instanceof HTMLInputElement && input.checked)
    .map((input) => input.value);
  await updateAccountModelGroups(accountId, selected);
}

async function updateAccountModelGroups(accountId, groupIds) {
  if (appState.manualBusy) return;
  setManualBusy('正在更新模型可用范围…');
  try {
    await request(`/api/accounts/${accountId}/model-groups`, {
      method: 'PATCH',
      body: JSON.stringify({ groupIds }),
    });
    await loadAccounts();
    showMessage('success', '模型设置已更新。');
  } finally {
    setManualBusy('');
  }
}

async function selectJsonFile() {
  return await new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => {
      resolve(input.files && input.files[0] ? input.files[0] : null);
    }, { once: true });
    input.click();
  });
}

function buildCredentialFilename(label, accountId) {
  const raw = (label && label.trim()) || accountId || 'account';
  const safe = raw.replace(/[^\w.-]+/g, '_') || accountId || 'account';
  return `${safe}-authorized_user.json`;
}

function inferLabelFromJson(payload, fileName) {
  if (payload && typeof payload === 'object') {
    const fromLabel =
      typeof payload.label === 'string' ? payload.label.trim() : '';
    if (fromLabel) {
      return fromLabel;
    }
    const fromProject =
      typeof payload.project_id === 'string' ? payload.project_id.trim() : '';
    if (fromProject) {
      return fromProject;
    }
  }
  if (typeof fileName === 'string' && fileName) {
    const base = fileName.replace(/\.[^.]+$/, '');
    if (base) {
      return base;
    }
  }
  return '';
}

function inferProjectIdFromJson(payload) {
  if (payload && typeof payload === 'object') {
    const value =
      typeof payload.project_id === 'string'
        ? payload.project_id.trim()
        : typeof payload.projectId === 'string'
          ? payload.projectId.trim()
          : '';
    if (value) {
      return value;
    }
  }
  return null;
}

function showMessage(type, text) {
  const div = document.createElement('div');
  div.className = `message ${type}`;
  div.textContent = text;
  messageContainer.innerHTML = '';
  messageContainer.appendChild(div);
  setTimeout(() => {
    if (messageContainer.contains(div)) {
      div.remove();
    }
  }, 5000);
}

async function request(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      const text = await response.text();
      let data;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = undefined;
        }
      }
      const message =
        extractErrorMessage(data) || text || `请求失败: ${response.status}`;
      throw new Error(message);
    }
    if (response.status === 204) {
      return null;
    }
    return await response.json();
  } finally {
    // request 函数已经会自动管理 busy 状态，不需要在 try/finally 里处理
  }
}

function extractErrorMessage(payload) {
  if (payload == null) return '';
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed) return trimmed;
    return '';
  }
  if (typeof payload !== 'object') return '';
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message.trim();
  }
  if (
    typeof payload.error_description === 'string' &&
    payload.error_description.trim()
  ) {
    return payload.error_description.trim();
  }
  const errorValue = payload.error;
  if (typeof errorValue === 'string' && errorValue.trim()) {
    return errorValue.trim();
  }
  if (errorValue && typeof errorValue === 'object') {
    const nested = extractErrorMessage(errorValue);
    if (nested) return nested;
  }
  for (const key of ['details', 'errors']) {
    const value = payload[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const nested = extractErrorMessage(entry);
        if (nested) return nested;
      }
    }
  }
  return '';
}

function formatRelativeTime(dateLike) {
  const date = new Date(dateLike);
  const diff = date.getTime() - Date.now();
  if (!Number.isFinite(diff)) return '未知时间';
  const minutes = Math.round(diff / 60000);
  if (minutes > 60) {
    const hours = Math.round(minutes / 60);
    return `${hours} 小时后`;
  }
  if (minutes > 0) return `${minutes} 分钟后`;
  return '刚刚';
}

function formatTimestamp(dateLike) {
  const date = new Date(dateLike);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString();
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function syncServerBusyState() {
  const busyAccount = state.accounts.find(
    (acc) => acc.statusState && blockingStatusStates.has(acc.statusState),
  );
  if (busyAccount) {
    setServerBusy(
      busyAccount.statusMessage
        ? `账户 ${busyAccount.label}：${busyAccount.statusMessage}`
        : `账户 ${busyAccount.label} 正在执行 ${busyAccount.statusState}`,
    );
  } else {
    setServerBusy('');
  }
}

setActiveTab(state.activeTab);
renderStats();
loadAccounts();
loadModelGroups();

async function handleSaveProject(card, accountId) {
  const input = card.querySelector('[data-project-input]');
  if (!input) return;
  await updateProject(accountId, input.value.trim() || null);
}

async function updateProject(accountId, projectId) {
  if (appState.manualBusy) return;
  setManualBusy('正在更新项目设置…');
  try {
    await request(`/api/accounts/${accountId}/project`, {
      method: 'PATCH',
      body: JSON.stringify({ projectId }),
    });
    await loadAccounts();
    showMessage('success', '项目 ID 已更新。');
  } finally {
    setManualBusy('');
  }
}

async function handleSaveTier(card, accountId) {
  const select = card.querySelector('[data-tier-select]');
  if (!select) return;
  await updateTier(accountId, select.value || null);
}

async function updateTier(accountId, tier) {
  if (appState.manualBusy) return;
  setManualBusy('正在设置首选等级...');
  try {
    const payload = tier ? { tier } : { tier: null };
    await request(`/api/accounts/${accountId}/tier`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    await loadAccounts();
    showMessage('success', '首选等级已设置');
  } finally {
    setManualBusy('');
  }
}
