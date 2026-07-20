import { Notice, Plugin, PluginSettingTab, Setting, setIcon, TFile, type App } from 'obsidian';

const NOTEBOOK_NAVIGATOR_PLUGIN_ID = 'notebook-navigator';
const NOTEBOOK_NAVIGATOR_TAG_SELECTOR = '.nn-tag, .nn-navitem';
const NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR = '.nn-tag.nn-selected, .nn-navitem.nn-selected';
const NOTEBOOK_NAVIGATOR_ROW_SELECTOR = '.nn-navitem';
const RELATION_LINES_CLASS = 'nncp-relation-lines';
const RELATION_LINES_DOTTED_CLASS = 'nncp-relation-lines-dotted';
const RELATION_TRUNK_CLASS = 'nncp-relation-trunk';
const RELATION_ELBOW_CLASS = 'nncp-relation-elbow';
const FOCUS_DIMMING_CLASS = 'nncp-focus-dimming';
const OUTSIDE_FOCUS_CLASS = 'nncp-outside-focus';
const NOTEBOOK_NAVIGATOR_TAG_ONLY_SELECTOR = '.nn-tag, .nn-navitem[data-tag], .nn-navitem[data-nav-item-type="tag"]';
const TAG_LABEL_SELECTOR = '.nn-navitem-name, .nn-tag-label, .nn-navitem-label, .nn-navitem-title, .nn-tag-name';
const QUICK_ACTION_PANEL_SELECTOR = '.nn-quick-actions-panel';
const QUICK_ACTION_ITEM_SELECTOR = '.nn-quick-action-item';
const QUICK_ACTION_FILE_SELECTOR = '.nn-file[data-path]';
const QUICK_ACTION_TRASH_CLASS = 'nncp-quick-action-trash';
const QUICK_ACTION_TRASH_SEPARATOR_CLASS = 'nncp-quick-action-trash-separator';
const NEW_NOTE_TAG_ARM_WINDOW_MS = 15_000;
const NEW_NOTE_COMMAND_IDS = new Set([
  'editor:new-file',
  'file-explorer:new-file',
  'app:new-note',
  'create-new-note'
]);

type RelationLineStyle = 'solid' | 'dotted';
type RelationLineColorMode = 'normal' | 'muted' | 'faint';
type FrontmatterTagClickBehavior = 'search' | 'navigate';
type TagCaseMode = 'none' | 'lower' | 'upper' | 'camel';

interface NotebookNavigatorCompanionSettings {
  autoEnableDescendantRollup: boolean;
  enableClickWatcher: boolean;
  enableKeyboardWatcher: boolean;
  enableWorkspaceWatchers: boolean;
  descendantRollupPollIntervalMs: number;
  showCommandNotices: boolean;
  relationLinesEnabled: boolean;
  relationLineStyle: RelationLineStyle;
  relationLineColorMode: RelationLineColorMode;
  frontmatterTagClickBehavior: FrontmatterTagClickBehavior;
  autoTagCtrlNNewNotesFromSelectedTag: boolean;
  dimTagsOutsideFocusedTree: boolean;
  addDeleteToQuickActions: boolean;
  tagCaseInNavigator: TagCaseMode;
}

const DEFAULT_SETTINGS: NotebookNavigatorCompanionSettings = {
  autoEnableDescendantRollup: true,
  enableClickWatcher: true,
  enableKeyboardWatcher: true,
  enableWorkspaceWatchers: true,
  descendantRollupPollIntervalMs: 2000,
  showCommandNotices: true,
  relationLinesEnabled: true,
  relationLineStyle: 'solid',
  relationLineColorMode: 'normal',
  frontmatterTagClickBehavior: 'search',
  autoTagCtrlNNewNotesFromSelectedTag: false,
  dimTagsOutsideFocusedTree: false,
  addDeleteToQuickActions: true,
  tagCaseInNavigator: 'none'
};

interface NotebookNavigatorUXPreferences {
  includeDescendantNotes?: boolean;
}

interface NotebookNavigatorPluginApi {
  getUXPreferences: () => NotebookNavigatorUXPreferences | null;
  setIncludeDescendantNotes: (value: boolean) => void;
  api?: {
    navigation?: {
      navigateToTag?: (tag: string) => Promise<boolean> | boolean;
    };
    selection?: {
      getNavItem?: () => {
        type: 'folder' | 'tag' | 'property' | 'none';
        tag: string | null;
      };
    };
  } | null;
}

interface ObsidianPluginRegistry {
  plugins?: Record<string, unknown>;
}

type AppWithPluginRegistry = App & {
  plugins?: ObsidianPluginRegistry;
};

function isNotebookNavigatorPluginApi(plugin: unknown): plugin is NotebookNavigatorPluginApi {
  if (!plugin || typeof plugin !== 'object') {
    return false;
  }

  const candidate = plugin as Partial<NotebookNavigatorPluginApi>;
  return typeof candidate.getUXPreferences === 'function' && typeof candidate.setIncludeDescendantNotes === 'function';
}

export default class NotebookNavigatorCompanionPlugin extends Plugin {
  private companionSettings: NotebookNavigatorCompanionSettings = DEFAULT_SETTINGS;
  private lastBackgroundCheckAt = 0;
  private quickActionObserver: MutationObserver | null = null;
  private pendingCtrlNTagForNextNote: { tag: string; armedAt: number } | null = null;
  private tagCaseOriginalText = new Map<HTMLElement, { identity: string; original: string }>();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.handleTagClick = this.handleTagClick.bind(this);
    this.handleFrontmatterTagClick = this.handleFrontmatterTagClick.bind(this);
    this.handleTagKeyboardSelection = this.handleTagKeyboardSelection.bind(this);
    this.handleCtrlNKeydown = this.handleCtrlNKeydown.bind(this);
    this.enableForSelectedTag = this.enableForSelectedTag.bind(this);

    this.applyRelationLineClasses();
    this.injectRelationLineStyles();
    this.addSettingTab(new NotebookNavigatorCompanionSettingTab(this.app, this));
    this.setupQuickActionDeleteEnhancer();
    this.installNewNoteCommandArmHook();

    document.addEventListener('click', this.handleFrontmatterTagClick, true);
    document.addEventListener('click', this.handleTagClick, true);
    document.addEventListener('keydown', this.handleCtrlNKeydown, true);
    document.addEventListener('keyup', this.handleTagKeyboardSelection, true);
    this.register(() => document.removeEventListener('click', this.handleFrontmatterTagClick, true));
    this.register(() => document.removeEventListener('click', this.handleTagClick, true));
    this.register(() => document.removeEventListener('keydown', this.handleCtrlNKeydown, true));
    this.register(() => document.removeEventListener('keyup', this.handleTagKeyboardSelection, true));
    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (file instanceof TFile) {
          void this.handleVaultFileCreate(file);
        }
      })
    );

    this.addCommand({
      id: 'enable-tag-descendant-rollup-now',
      name: 'Enable tag descendant rollup now',
      callback: () => {
        this.enableTagDescendants(true);
      }
    });
    this.addCommand({
      id: 'set-relation-lines-solid',
      name: 'Set relation lines to solid',
      callback: () => {
        this.setRelationLines(true, 'solid', true);
      }
    });
    this.addCommand({
      id: 'set-relation-lines-dotted',
      name: 'Set relation lines to dotted',
      callback: () => {
        this.setRelationLines(true, 'dotted', true);
      }
    });
    this.addCommand({
      id: 'disable-relation-lines',
      name: 'Disable relation lines',
      callback: () => {
        this.setRelationLines(false, this.companionSettings.relationLineStyle, true);
      }
    });
    this.addCommand({
      id: 'enable-relation-lines',
      name: 'Enable relation lines',
      callback: () => {
        this.setRelationLines(true, this.companionSettings.relationLineStyle, true);
      }
    });

    this.registerEvent(this.app.workspace.on('layout-change', this.enableForSelectedTag));
    this.registerEvent(this.app.workspace.on('active-leaf-change', this.enableForSelectedTag));
    this.registerInterval(window.setInterval(() => this.runBackgroundRollupCheck(), 500));
    this.registerInterval(
      window.setInterval(() => {
        if (this.companionSettings.tagCaseInNavigator !== 'none') {
          this.applyTagCaseTransform();
        }
      }, 500)
    );
    window.setTimeout(this.enableForSelectedTag, 1000);
  }

  onunload(): void {
    document.body.classList.remove(RELATION_LINES_CLASS, RELATION_LINES_DOTTED_CLASS, FOCUS_DIMMING_CLASS);
    document.body.style.removeProperty('--nncp-relation-line-color');
    this.clearRelationLineDecorations();
    this.clearFocusedTreeDimming();
    this.disconnectQuickActionDeleteEnhancer();
    this.removeQuickActionDeleteButtons();
    this.restoreAllTagLabels();
  }

  private getNotebookNavigatorPlugin(): NotebookNavigatorPluginApi | null {
    const appWithPlugins = this.app as AppWithPluginRegistry;
    const plugin = appWithPlugins.plugins?.plugins?.[NOTEBOOK_NAVIGATOR_PLUGIN_ID];

    if (!isNotebookNavigatorPluginApi(plugin)) {
      return null;
    }

    return plugin;
  }

  private enableTagDescendants(showNotice: boolean): boolean {
    const notebookNavigator = this.getNotebookNavigatorPlugin();
    if (!notebookNavigator) {
      if (showNotice && this.companionSettings.showCommandNotices) {
        new Notice('Notebook Navigator is not loaded or no longer exposes descendant-note controls.');
      }
      return false;
    }

    const preferences = notebookNavigator.getUXPreferences();
    if (!preferences || preferences.includeDescendantNotes !== true) {
      notebookNavigator.setIncludeDescendantNotes(true);
    }

    if (showNotice && this.companionSettings.showCommandNotices) {
      new Notice('Notebook Navigator tag descendant rollup is enabled.');
    }
    return true;
  }

  private enableForSelectedTag(): void {
    if (this.companionSettings.relationLinesEnabled) {
      this.refreshRelationLineDecorations();
    }
    this.refreshFocusedTreeDimming();
    this.applyTagCaseTransform();

    if (!this.companionSettings.autoEnableDescendantRollup || !this.companionSettings.enableWorkspaceWatchers) {
      return;
    }

    if (document.querySelector(NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR)) {
      this.enableTagDescendants(false);
    }
  }

  private handleTagClick(event: MouseEvent): void {
    const target = this.getElementFromEventTarget(event.target);
    if (!target || !target.closest(NOTEBOOK_NAVIGATOR_TAG_SELECTOR)) {
      return;
    }

    window.setTimeout(() => {
      if (this.companionSettings.autoEnableDescendantRollup && this.companionSettings.enableClickWatcher) {
        this.enableTagDescendants(false);
      }
      this.refreshRelationLineDecorations();
      this.refreshFocusedTreeDimming();
      this.applyTagCaseTransform();
    }, 0);
  }

  private handleFrontmatterTagClick(event: MouseEvent): void {
    if (this.companionSettings.frontmatterTagClickBehavior !== 'navigate') {
      return;
    }

    const target = this.getElementFromEventTarget(event.target);
    if (!target) {
      return;
    }

    const normalizedTag = this.getFrontmatterTagFromTarget(target);
    if (!normalizedTag) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    void this.navigateToNotebookNavigatorTag(normalizedTag);
  }

  private getFrontmatterTagFromTarget(target: Element): string | null {
    if (target.closest(NOTEBOOK_NAVIGATOR_TAG_SELECTOR)) {
      return null;
    }

    const metadataProperty = target.closest('.metadata-property[data-property-key]');
    if (!(metadataProperty instanceof HTMLElement)) {
      return null;
    }

    const propertyKey = (metadataProperty.getAttribute('data-property-key') ?? '').trim().toLowerCase();
    if (propertyKey !== 'tags' && propertyKey !== 'tag') {
      return null;
    }

    const frontmatterTagElement = target.closest('.metadata-property [data-href^="#"], .metadata-property .multi-select-pill, .metadata-property .tag');
    if (!frontmatterTagElement) {
      return null;
    }
    if (!metadataProperty.contains(frontmatterTagElement)) {
      return null;
    }

    const removeControl = target.closest(
      '.multi-select-pill-remove-button, .multi-select-pill-remove-icon, button[aria-label*="remove" i], [role="button"][aria-label*="remove" i], [aria-label*="remove tag" i]'
    );
    if (removeControl && frontmatterTagElement.contains(removeControl)) {
      return null;
    }

    const rawTagValue =
      frontmatterTagElement.getAttribute('data-href') ??
      frontmatterTagElement.getAttribute('href') ??
      frontmatterTagElement.getAttribute('aria-label') ??
      frontmatterTagElement.textContent ??
      '';
    const normalizedValue = this.normalizeTagValue(rawTagValue);
    return normalizedValue.length > 0 ? normalizedValue : null;
  }

  private async navigateToNotebookNavigatorTag(normalizedTag: string): Promise<boolean> {
    if (!this.getNotebookNavigatorPlugin()) {
      return false;
    }

    const appliedWithApi = await this.navigateToTagViaNotebookNavigatorApi(normalizedTag);

    const notebookNavigatorTags = Array.from(
      document.querySelectorAll(
        '.nn-tag, .nn-navitem[data-tag], .nn-navitem[data-value^="#"], .nn-navitem[data-item-type="tag"]'
      )
    );
    const matchingTag = notebookNavigatorTags.find((tagElement) => this.getNavigatorTagValue(tagElement) === normalizedTag);
    if (!matchingTag || !(matchingTag instanceof HTMLElement)) {
      if (appliedWithApi) {
        return true;
      }
      if (this.companionSettings.showCommandNotices) {
        new Notice(`Notebook Navigator tag not found: #${normalizedTag}`);
      }
      return false;
    }

    this.triggerNotebookNavigatorTagClick(matchingTag);
    return true;
  }

  private async navigateToTagViaNotebookNavigatorApi(normalizedTag: string): Promise<boolean> {
    const notebookNavigator = this.getNotebookNavigatorPlugin();
    const navigateToTag = notebookNavigator?.api?.navigation?.navigateToTag;
    if (typeof navigateToTag !== 'function') {
      return false;
    }

    try {
      const canonicalResult = await Promise.resolve(navigateToTag(normalizedTag));
      if (canonicalResult) {
        return true;
      }
      const hashResult = await Promise.resolve(navigateToTag(`#${normalizedTag}`));
      if (hashResult) {
        return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  private triggerNotebookNavigatorTagClick(tagElement: HTMLElement): void {
    const primaryTarget =
      tagElement.querySelector<HTMLElement>(
        '.nn-navitem-content, .nn-tag-label, .nn-navitem-label, .nn-navitem-title, .nn-tag-name'
      ) ?? tagElement;
    primaryTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  }

  private getNavigatorTagValue(tagElement: Element): string | null {
    const dataTagValue = this.normalizeTagValue(tagElement.getAttribute('data-tag') ?? '');
    if (dataTagValue.length > 0) {
      return dataTagValue;
    }

    const dataValue = this.normalizeTagValue(tagElement.getAttribute('data-value') ?? '');
    if (dataValue.length > 0) {
      return dataValue;
    }

    const ariaLabelValue = this.normalizeTagValue(tagElement.getAttribute('aria-label') ?? '');
    if (ariaLabelValue.length > 0) {
      return ariaLabelValue;
    }

    const preferredLabel =
      tagElement.querySelector('.nn-tag-label, .nn-navitem-label, .nn-navitem-title, .nn-tag-name')?.textContent ??
      tagElement.textContent ??
      '';
    const textContent = this.normalizeTagValue(preferredLabel.replace(/\s+\(\d+\)\s*$/, ''));
    return textContent.length > 0 ? textContent : null;
  }

  private getTagRowIdentity(tagElement: Element): string {
    return (
      tagElement.getAttribute('data-tag') ??
      tagElement.getAttribute('data-value') ??
      tagElement.getAttribute('data-path') ??
      tagElement.getAttribute('aria-label') ??
      ''
    );
  }

  private applyTagCaseTransform(): void {
    const mode = this.companionSettings.tagCaseInNavigator;
    const tagRows = Array.from(document.querySelectorAll<HTMLElement>(NOTEBOOK_NAVIGATOR_TAG_ONLY_SELECTOR));
    const seenLabels = new Set<HTMLElement>();

    for (const row of tagRows) {
      const label = row.querySelector<HTMLElement>(TAG_LABEL_SELECTOR);
      if (!label) {
        continue;
      }
      seenLabels.add(label);

      const identity = this.getTagRowIdentity(row);
      const cached = this.tagCaseOriginalText.get(label);
      let original: string;
      if (cached && identity !== '' && cached.identity === identity) {
        original = cached.original;
      } else {
        original = label.textContent ?? '';
        this.tagCaseOriginalText.set(label, { identity, original });
      }

      const nextText = this.computeCasedTagLabel(original, mode);
      if (label.textContent !== nextText) {
        label.textContent = nextText;
      }
    }

    for (const cachedLabel of Array.from(this.tagCaseOriginalText.keys())) {
      if (!cachedLabel.isConnected || !seenLabels.has(cachedLabel)) {
        this.tagCaseOriginalText.delete(cachedLabel);
      }
    }
  }

  private restoreAllTagLabels(): void {
    for (const [label, cached] of this.tagCaseOriginalText.entries()) {
      if (label.isConnected) {
        label.textContent = cached.original;
      }
    }
    this.tagCaseOriginalText.clear();
  }

  private computeCasedTagLabel(original: string, mode: TagCaseMode): string {
    switch (mode) {
      case 'lower':
        return original.toLowerCase();
      case 'upper':
        return original.toUpperCase();
      case 'camel':
        return this.toCamelCaseLabel(original);
      default:
        return original;
    }
  }

  private toCamelCaseLabel(text: string): string {
    const countSuffixMatch = text.match(/^(.*?)(\s*\(\d+\)\s*)$/);
    const main = countSuffixMatch ? countSuffixMatch[1] ?? text : text;
    const suffix = countSuffixMatch ? countSuffixMatch[2] ?? '' : '';

    const camelCased = main
      .split('/')
      .map((segment) => this.toCamelCaseSegment(segment))
      .join('/');

    return `${camelCased}${suffix}`;
  }

  private toCamelCaseSegment(segment: string): string {
    const words = segment.split(/[\s_-]+/).filter((word) => word.length > 0);
    if (words.length === 0) {
      return segment;
    }

    return words
      .map((word, index) => {
        const lower = word.toLowerCase();
        if (index === 0) {
          return lower;
        }
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      })
      .join('');
  }

  private normalizeTagValue(value: string): string {
    const trimmed = value.trim();
    const tagMatch = trimmed.match(/#([A-Za-z0-9/_-]+)/);
    if (tagMatch && tagMatch[1]) {
      return tagMatch[1].toLowerCase();
    }

    return trimmed.replace(/^#+/, '').toLowerCase();
  }

  private getElementFromEventTarget(target: EventTarget | null): Element | null {
    if (target instanceof Element) {
      return target;
    }
    if (target instanceof Node) {
      return target.parentElement;
    }
    return null;
  }

  private installNewNoteCommandArmHook(): void {
    const appWithCommands = this.app as App & {
      commands?: { executeCommandById?: (commandId: string) => boolean };
    };
    const commandManager = appWithCommands.commands;
    if (!commandManager || typeof commandManager.executeCommandById !== 'function') {
      return;
    }

    const originalExecuteCommandById = commandManager.executeCommandById.bind(commandManager);
    commandManager.executeCommandById = (commandId: string): boolean => {
      if (this.shouldArmNextNoteTagForCommand(commandId)) {
        this.armPendingTagForNextNote();
      }
      return originalExecuteCommandById(commandId);
    };

    this.register(() => {
      commandManager.executeCommandById = originalExecuteCommandById;
    });
  }

  private shouldArmNextNoteTagForCommand(commandId: string): boolean {
    if (!this.companionSettings.autoTagCtrlNNewNotesFromSelectedTag) {
      return false;
    }
    if (NEW_NOTE_COMMAND_IDS.has(commandId)) {
      return true;
    }

    const normalizedCommandId = commandId.toLowerCase();
    if (normalizedCommandId.includes('folder')) {
      return false;
    }

    return (
      normalizedCommandId.includes('new') &&
      (normalizedCommandId.includes('note') || normalizedCommandId.includes('file'))
    );
  }

  private armPendingTagForNextNote(): void {
    const selectedTag = this.getSelectedNotebookNavigatorTag();
    if (!selectedTag) {
      return;
    }
    this.pendingCtrlNTagForNextNote = { tag: selectedTag, armedAt: Date.now() };
  }

  private handleCtrlNKeydown(event: KeyboardEvent): void {
    if (!this.companionSettings.autoTagCtrlNNewNotesFromSelectedTag || event.repeat) {
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key.toLowerCase() !== 'n') {
      return;
    }

    this.armPendingTagForNextNote();
  }

  private getSelectedNotebookNavigatorTag(): string | null {
    const notebookNavigator = this.getNotebookNavigatorPlugin();
    const navItem = notebookNavigator?.api?.selection?.getNavItem?.();
    if (navItem?.type === 'tag') {
      const selectedTagFromApi = this.normalizeTagValue(navItem.tag ?? '');
      if (selectedTagFromApi) {
        return selectedTagFromApi;
      }
    }

    const storedTag = this.normalizeTagValue(window.localStorage.getItem('notebook-navigator-selected-tag') ?? '');
    if (storedTag) {
      return storedTag;
    }

    const selectedElement = document.querySelector(NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR);
    if (!(selectedElement instanceof Element)) {
      return null;
    }

    return this.getNavigatorTagValue(selectedElement);
  }

  private async handleVaultFileCreate(file: TFile): Promise<void> {
    let pending = this.pendingCtrlNTagForNextNote;
    this.pendingCtrlNTagForNextNote = null;
    if (!pending && this.companionSettings.autoTagCtrlNNewNotesFromSelectedTag && this.isLikelyUntitledNewNote(file)) {
      const selectedTag = this.getSelectedNotebookNavigatorTag();
      if (selectedTag) {
        pending = { tag: selectedTag, armedAt: Date.now() };
      }
    }
    if (!pending || file.extension !== 'md') {
      return;
    }
    if (Date.now() - pending.armedAt > NEW_NOTE_TAG_ARM_WINDOW_MS) {
      return;
    }

    await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
      const nextTag = pending.tag;
      const tagsValue = frontmatter.tags;

      if (tagsValue === undefined || tagsValue === null || tagsValue === '') {
        frontmatter.tags = [nextTag];
        return;
      }

      const normalizedExistingTags = new Set<string>();
      const tagList = Array.isArray(tagsValue) ? tagsValue : [tagsValue];
      const rewrittenTagList: string[] = [];

      for (const tagEntry of tagList) {
        const normalizedTag = this.normalizeTagValue(String(tagEntry ?? ''));
        if (!normalizedTag || normalizedExistingTags.has(normalizedTag)) {
          continue;
        }
        normalizedExistingTags.add(normalizedTag);
        rewrittenTagList.push(normalizedTag);
      }

      if (!normalizedExistingTags.has(nextTag)) {
        rewrittenTagList.push(nextTag);
      }

      frontmatter.tags = rewrittenTagList;
    });
  }

  private isLikelyUntitledNewNote(file: TFile): boolean {
    return /^Untitled(?:\s+\d+)?$/i.test(file.basename.trim());
  }

  private handleTagKeyboardSelection(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }

    const target = this.getElementFromEventTarget(event.target);
    if (!target || !target.closest(NOTEBOOK_NAVIGATOR_TAG_SELECTOR)) {
      return;
    }

    window.setTimeout(() => {
      if (this.companionSettings.autoEnableDescendantRollup && this.companionSettings.enableKeyboardWatcher) {
        this.enableTagDescendants(false);
      }
      this.refreshRelationLineDecorations();
      this.refreshFocusedTreeDimming();
    }, 0);
  }

  private injectRelationLineStyles(): void {
    const styleElement = document.createElement('style');
    styleElement.setAttribute('id', 'nncp-relation-lines-style');
    styleElement.textContent = `
      body.${RELATION_LINES_CLASS} ${NOTEBOOK_NAVIGATOR_ROW_SELECTOR} {
        position: relative;
      }

      body.${RELATION_LINES_CLASS} .${RELATION_TRUNK_CLASS},
      body.${RELATION_LINES_CLASS} .${RELATION_ELBOW_CLASS} {
        position: absolute;
        pointer-events: none;
        z-index: 1;
      }

      body.${RELATION_LINES_CLASS} .${RELATION_TRUNK_CLASS} {
        top: -2px;
        bottom: -2px;
        border-inline-start: 1px solid var(--nncp-relation-line-color);
      }

      body.${RELATION_LINES_CLASS} .${RELATION_ELBOW_CLASS} {
        top: 50%;
        transform: translateY(-50%);
        border-top: 1px solid var(--nncp-relation-line-color);
      }

      body.${RELATION_LINES_CLASS} .nn-navitem-chevron {
        display: none;
      }

      body.${RELATION_LINES_DOTTED_CLASS} .${RELATION_TRUNK_CLASS} {
        border-inline-start-style: dotted;
      }

      body.${RELATION_LINES_DOTTED_CLASS} .${RELATION_ELBOW_CLASS} {
        border-top-style: dotted;
      }

      body.${FOCUS_DIMMING_CLASS} ${NOTEBOOK_NAVIGATOR_ROW_SELECTOR}.${OUTSIDE_FOCUS_CLASS} > .nn-navitem-content {
        opacity: 0.52;
        filter: saturate(0.45);
      }

      ${QUICK_ACTION_PANEL_SELECTOR} .${QUICK_ACTION_TRASH_CLASS}:hover {
        color: var(--text-error);
      }
    `;
    document.head.appendChild(styleElement);
    this.register(() => styleElement.remove());
  }

  private applyRelationLineClasses(): void {
    const colorByMode: Record<RelationLineColorMode, string> = {
      normal: 'var(--text-normal)',
      muted: 'var(--text-muted)',
      faint: 'var(--text-faint)'
    };
    document.body.style.setProperty('--nncp-relation-line-color', colorByMode[this.companionSettings.relationLineColorMode]);

    document.body.classList.toggle(RELATION_LINES_CLASS, this.companionSettings.relationLinesEnabled);
    document.body.classList.toggle(
      RELATION_LINES_DOTTED_CLASS,
      this.companionSettings.relationLinesEnabled && this.companionSettings.relationLineStyle === 'dotted'
    );
    if (this.companionSettings.relationLinesEnabled) {
      this.refreshRelationLineDecorations();
    } else {
      this.clearRelationLineDecorations();
    }
    this.refreshFocusedTreeDimming();
    this.enhanceQuickActionPanels();
    this.applyTagCaseTransform();
  }

  private async setRelationLines(
    enabled: boolean,
    style: RelationLineStyle,
    showNotice: boolean
  ): Promise<void> {
    await this.updateSettings({
      relationLinesEnabled: enabled,
      relationLineStyle: style
    });

    if (!showNotice) {
      return;
    }

    if (!enabled) {
      if (this.companionSettings.showCommandNotices) {
        new Notice('Notebook Navigator relation lines are disabled.');
      }
      return;
    }

    if (this.companionSettings.showCommandNotices) {
      new Notice(`Notebook Navigator relation lines are enabled (${style}).`);
    }
  }

  getSettings(): NotebookNavigatorCompanionSettings {
    return { ...this.companionSettings };
  }

  async updateSettings(nextSettings: Partial<NotebookNavigatorCompanionSettings>): Promise<void> {
    this.companionSettings = {
      ...this.companionSettings,
      ...nextSettings
    };
    await this.saveData(this.companionSettings);
    this.applyRelationLineClasses();
  }

  private async loadSettings(): Promise<void> {
    const savedSettings = await this.loadData();
    this.companionSettings = { ...DEFAULT_SETTINGS, ...(savedSettings ?? {}) };
  }

  private runBackgroundRollupCheck(): void {
    if (!this.companionSettings.autoEnableDescendantRollup) {
      return;
    }

    const interval = Math.max(500, this.companionSettings.descendantRollupPollIntervalMs);
    const now = Date.now();
    if (now - this.lastBackgroundCheckAt < interval) {
      return;
    }
    this.lastBackgroundCheckAt = now;

    if (document.querySelector(NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR)) {
      this.enableTagDescendants(false);
    }
  }

  private setupQuickActionDeleteEnhancer(): void {
    this.enhanceQuickActionPanels();
    this.quickActionObserver = new MutationObserver(() => this.enhanceQuickActionPanels());
    this.quickActionObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
    this.register(() => this.disconnectQuickActionDeleteEnhancer());
  }

  private disconnectQuickActionDeleteEnhancer(): void {
    if (!this.quickActionObserver) {
      return;
    }
    this.quickActionObserver.disconnect();
    this.quickActionObserver = null;
  }

  private enhanceQuickActionPanels(): void {
    if (!this.companionSettings.addDeleteToQuickActions) {
      this.removeQuickActionDeleteButtons();
      return;
    }

    for (const panel of Array.from(document.querySelectorAll(QUICK_ACTION_PANEL_SELECTOR))) {
      if (!(panel instanceof HTMLElement)) {
        continue;
      }
      if (panel.querySelector(`.${QUICK_ACTION_TRASH_CLASS}`)) {
        continue;
      }

      const deleteButton = document.createElement('div');
      deleteButton.className = `${QUICK_ACTION_ITEM_SELECTOR.replace('.', '')} ${QUICK_ACTION_TRASH_CLASS}`;
      deleteButton.setAttribute('title', 'Delete file');
      deleteButton.setAttribute('aria-label', 'Delete file');
      deleteButton.setAttribute('role', 'button');
      deleteButton.setAttribute('tabindex', '0');
      setIcon(deleteButton, 'trash-2');
      deleteButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void this.handleQuickActionDelete(deleteButton);
      });

      const existingItems = panel.querySelectorAll(QUICK_ACTION_ITEM_SELECTOR);
      if (existingItems.length > 0) {
        const separator = document.createElement('div');
        separator.className = `nn-quick-action-separator ${QUICK_ACTION_TRASH_SEPARATOR_CLASS}`;
        panel.appendChild(separator);
      }
      panel.appendChild(deleteButton);
    }
  }

  private removeQuickActionDeleteButtons(): void {
    for (const element of Array.from(document.querySelectorAll(`.${QUICK_ACTION_TRASH_CLASS}, .${QUICK_ACTION_TRASH_SEPARATOR_CLASS}`))) {
      element.remove();
    }
  }

  private async handleQuickActionDelete(button: HTMLElement): Promise<void> {
    const fileRow = button.closest(QUICK_ACTION_FILE_SELECTOR);
    if (!(fileRow instanceof HTMLElement)) {
      return;
    }

    const path = fileRow.getAttribute('data-path');
    if (!path) {
      return;
    }

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      if (this.companionSettings.showCommandNotices) {
        new Notice(`Could not find file: ${path}`);
      }
      return;
    }

    await this.app.fileManager.trashFile(file);
  }

  private refreshFocusedTreeDimming(): void {
    this.clearFocusedTreeDimming();
    document.body.classList.toggle(FOCUS_DIMMING_CLASS, this.companionSettings.dimTagsOutsideFocusedTree);

    if (!this.companionSettings.dimTagsOutsideFocusedTree) {
      return;
    }

    const rows = Array.from(document.querySelectorAll(NOTEBOOK_NAVIGATOR_ROW_SELECTOR)).filter(
      (row): row is HTMLElement => row instanceof HTMLElement
    );
    if (rows.length === 0) {
      return;
    }

    const selectedIndex = rows.findIndex((row) => row.classList.contains('nn-selected'));
    if (selectedIndex < 0) {
      return;
    }

    const selectedRow = rows[selectedIndex];
    if (!selectedRow) {
      return;
    }
    const selectedLevel = this.getRowLevel(selectedRow);
    const indicesInFocus = new Set<number>([selectedIndex]);

    for (let index = selectedIndex + 1; index < rows.length; index += 1) {
      const row = rows[index];
      if (!row) {
        continue;
      }
      const level = this.getRowLevel(row);
      if (level <= selectedLevel) {
        break;
      }
      indicesInFocus.add(index);
    }

    let expectedAncestorLevel = selectedLevel - 1;
    for (let index = selectedIndex - 1; index >= 0 && expectedAncestorLevel >= 0; index -= 1) {
      const row = rows[index];
      if (!row) {
        continue;
      }
      const level = this.getRowLevel(row);
      if (level === expectedAncestorLevel) {
        indicesInFocus.add(index);
        expectedAncestorLevel -= 1;
      }
    }

    rows.forEach((row, index) => {
      row.classList.toggle(OUTSIDE_FOCUS_CLASS, !indicesInFocus.has(index));
    });
  }

  private refreshRelationLineDecorations(): void {
    this.clearRelationLineDecorations();

    if (!this.companionSettings.relationLinesEnabled) {
      return;
    }

    const rows = Array.from(document.querySelectorAll(NOTEBOOK_NAVIGATOR_ROW_SELECTOR));
    for (const row of rows) {
      if (!(row instanceof HTMLElement)) {
        continue;
      }

      const level = this.getRowLevel(row);
      if (level < 1) {
        continue;
      }

      const trunk = document.createElement('span');
      trunk.classList.add(RELATION_TRUNK_CLASS);
      trunk.style.insetInlineStart = this.getConnectorInlineStart(level);

      const elbow = document.createElement('span');
      elbow.classList.add(RELATION_ELBOW_CLASS);
      elbow.style.insetInlineStart = this.getConnectorInlineStart(level);
      elbow.style.width = this.getConnectorElbowWidth();

      row.appendChild(trunk);
      row.appendChild(elbow);
    }
  }

  private clearRelationLineDecorations(): void {
    for (const connector of Array.from(document.querySelectorAll(`.${RELATION_TRUNK_CLASS}, .${RELATION_ELBOW_CLASS}`))) {
      connector.remove();
    }
  }

  private clearFocusedTreeDimming(): void {
    for (const row of Array.from(document.querySelectorAll(`${NOTEBOOK_NAVIGATOR_ROW_SELECTOR}.${OUTSIDE_FOCUS_CLASS}`))) {
      row.classList.remove(OUTSIDE_FOCUS_CLASS);
    }
  }

  private getRowLevel(row: HTMLElement): number {
    const levelFromStyle = Number.parseInt(row.style.getPropertyValue('--level').trim(), 10);
    if (Number.isFinite(levelFromStyle)) {
      return levelFromStyle;
    }

    const levelFromDataset = Number.parseInt(row.getAttribute('data-level') ?? '', 10);
    if (Number.isFinite(levelFromDataset)) {
      return levelFromDataset;
    }

    const levelFromAria = Number.parseInt(row.getAttribute('aria-level') ?? '', 10);
    if (Number.isFinite(levelFromAria)) {
      return levelFromAria - 1;
    }

    const levelFromComputedStyle = Number.parseInt(
      window.getComputedStyle(row).getPropertyValue('--level').trim(),
      10
    );
    if (Number.isFinite(levelFromComputedStyle)) {
      return levelFromComputedStyle;
    }

    return 0;
  }

  private getConnectorInlineStart(level: number): string {
    return `calc((${level} * var(--nn-setting-nav-indent)) + (var(--nn-nav-item-padding-horizontal) / 2))`;
  }

  private getConnectorElbowWidth(): string {
    return 'calc((var(--nn-nav-item-padding-horizontal) / 2) + 6px)';
  }
}

class NotebookNavigatorCompanionSettingTab extends PluginSettingTab {
  private readonly plugin: NotebookNavigatorCompanionPlugin;

  constructor(app: App, plugin: NotebookNavigatorCompanionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Notebook Navigator Companion Plugin' });
    containerEl.createEl('p', {
      text: 'Main behavior: when you select a parent tag, include notes from all subtags.'
    });

    const settings = this.plugin.getSettings();
    new Setting(containerEl)
      .setName('Show subtag notes in parent tags')
      .setDesc('Automatically keeps Include Descendant Notes enabled in Notebook Navigator.')
      .addToggle((toggle) => {
        toggle.setValue(settings.autoEnableDescendantRollup).onChange(async (value) => {
          await this.plugin.updateSettings({ autoEnableDescendantRollup: value });
        });
      });

    new Setting(containerEl)
      .setName('Dim tags outside focused tree')
      .setDesc('Slightly grey out tags not in the selected tag path/tree.')
      .addToggle((toggle) => {
        toggle.setValue(settings.dimTagsOutsideFocusedTree).onChange(async (value) => {
          await this.plugin.updateSettings({ dimTagsOutsideFocusedTree: value });
        });
      });

    new Setting(containerEl)
      .setName('Frontmatter tag click behavior')
      .setDesc('Choose whether frontmatter tag clicks run search or jump to Notebook Navigator.')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('search', 'Search (Obsidian default)')
          .addOption('navigate', 'Navigate in Notebook Navigator')
          .setValue(settings.frontmatterTagClickBehavior)
          .onChange(async (value: string) => {
            if (value !== 'search' && value !== 'navigate') {
              return;
            }
            await this.plugin.updateSettings({ frontmatterTagClickBehavior: value });
          });
      });

    new Setting(containerEl)
      .setName('Auto-tag new Ctrl+N notes from selected tag')
      .setDesc('When Ctrl+N creates a note, add the currently selected Notebook Navigator tag to frontmatter tags.')
      .addToggle((toggle) => {
        toggle.setValue(settings.autoTagCtrlNNewNotesFromSelectedTag).onChange(async (value) => {
          await this.plugin.updateSettings({ autoTagCtrlNNewNotesFromSelectedTag: value });
        });
      });

    new Setting(containerEl)
      .setName('Add delete icon to quick actions')
      .setDesc('Adds a trash icon to Notebook Navigator quick actions for deleting files.')
      .addToggle((toggle) => {
        toggle.setValue(settings.addDeleteToQuickActions).onChange(async (value) => {
          await this.plugin.updateSettings({ addDeleteToQuickActions: value });
        });
      });

    new Setting(containerEl)
      .setName('Tag case in navigator')
      .setDesc('Change how tags are displayed in the Notebook Navigator pane, without changing the underlying frontmatter tag.')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('none', 'As written')
          .addOption('lower', 'lowercase')
          .addOption('upper', 'UPPERCASE')
          .addOption('camel', 'camelCase')
          .setValue(settings.tagCaseInNavigator)
          .onChange(async (value: string) => {
            if (value !== 'none' && value !== 'lower' && value !== 'upper' && value !== 'camel') {
              return;
            }
            await this.plugin.updateSettings({ tagCaseInNavigator: value });
          });
      });

    containerEl.createEl('h3', { text: 'Relation lines' });
    new Setting(containerEl)
      .setName('Enable relation lines')
      .setDesc('Show tree-style connector lines in the tag navigation.')
      .addToggle((toggle) => {
        toggle.setValue(settings.relationLinesEnabled).onChange(async (value) => {
          await this.plugin.updateSettings({ relationLinesEnabled: value });
          styleSetting.setDisabled(!value);
          colorSetting.setDisabled(!value);
        });
      });

    const styleSetting = new Setting(containerEl)
      .setName('Relation line style')
      .setDesc('Choose whether relation lines are drawn as solid or dotted.')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('solid', 'Solid')
          .addOption('dotted', 'Dotted')
          .setValue(settings.relationLineStyle)
          .onChange(async (value: string) => {
            if (value !== 'solid' && value !== 'dotted') {
              return;
            }
            await this.plugin.updateSettings({ relationLineStyle: value });
          });
      });

    const colorSetting = new Setting(containerEl)
      .setName('Relation line color')
      .setDesc('Pick the contrast level for relation lines.')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('normal', 'Normal text color')
          .addOption('muted', 'Muted text color')
          .addOption('faint', 'Faint text color')
          .setValue(settings.relationLineColorMode)
          .onChange(async (value: string) => {
            if (value !== 'normal' && value !== 'muted' && value !== 'faint') {
              return;
            }
            await this.plugin.updateSettings({ relationLineColorMode: value });
          });
      });
    new Setting(containerEl)
      .setName('Reset to recommended defaults')
      .setDesc('Keep parent/subtag rollup on, line color visible, and advanced internals tuned automatically.')
      .addButton((button) => {
        button.setButtonText('Reset').onClick(async () => {
          await this.plugin.updateSettings({
            autoEnableDescendantRollup: true,
            enableClickWatcher: true,
            enableKeyboardWatcher: true,
            enableWorkspaceWatchers: true,
            descendantRollupPollIntervalMs: 2000,
            showCommandNotices: true,
            relationLinesEnabled: true,
            relationLineStyle: 'solid',
            relationLineColorMode: 'normal',
            frontmatterTagClickBehavior: 'search',
            autoTagCtrlNNewNotesFromSelectedTag: false,
            dimTagsOutsideFocusedTree: false,
            addDeleteToQuickActions: true,
            tagCaseInNavigator: 'none'
          });
          this.display();
        });
      });

    styleSetting.setDisabled(!settings.relationLinesEnabled);
    colorSetting.setDisabled(!settings.relationLinesEnabled);
  }
}
