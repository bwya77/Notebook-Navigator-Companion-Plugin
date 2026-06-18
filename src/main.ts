import { Notice, Plugin, type App } from 'obsidian';

const NOTEBOOK_NAVIGATOR_PLUGIN_ID = 'notebook-navigator';
const NOTEBOOK_NAVIGATOR_TAG_SELECTOR = '.nn-tag';
const NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR = '.nn-tag.nn-selected';

interface NotebookNavigatorUXPreferences {
  includeDescendantNotes?: boolean;
}

interface NotebookNavigatorPluginApi {
  getUXPreferences: () => NotebookNavigatorUXPreferences | null;
  setIncludeDescendantNotes: (value: boolean) => void;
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
  async onload(): Promise<void> {
    this.handleTagClick = this.handleTagClick.bind(this);
    this.handleTagKeyboardSelection = this.handleTagKeyboardSelection.bind(this);
    this.enableForSelectedTag = this.enableForSelectedTag.bind(this);

    document.addEventListener('click', this.handleTagClick, true);
    document.addEventListener('keyup', this.handleTagKeyboardSelection, true);
    this.register(() => document.removeEventListener('click', this.handleTagClick, true));
    this.register(() => document.removeEventListener('keyup', this.handleTagKeyboardSelection, true));

    this.addCommand({
      id: 'enable-tag-descendant-rollup-now',
      name: 'Enable tag descendant rollup now',
      callback: () => {
        this.enableTagDescendants(true);
      }
    });

    this.registerEvent(this.app.workspace.on('layout-change', this.enableForSelectedTag));
    this.registerEvent(this.app.workspace.on('active-leaf-change', this.enableForSelectedTag));
    this.registerInterval(window.setInterval(this.enableForSelectedTag, 2000));
    window.setTimeout(this.enableForSelectedTag, 1000);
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
      if (showNotice) {
        new Notice('Notebook Navigator is not loaded or no longer exposes descendant-note controls.');
      }
      return false;
    }

    const preferences = notebookNavigator.getUXPreferences();
    if (!preferences || preferences.includeDescendantNotes !== true) {
      notebookNavigator.setIncludeDescendantNotes(true);
    }

    if (showNotice) {
      new Notice('Notebook Navigator tag descendant rollup is enabled.');
    }
    return true;
  }

  private enableForSelectedTag(): void {
    if (document.querySelector(NOTEBOOK_NAVIGATOR_SELECTED_TAG_SELECTOR)) {
      this.enableTagDescendants(false);
    }
  }

  private handleTagClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(NOTEBOOK_NAVIGATOR_TAG_SELECTOR)) {
      return;
    }

    window.setTimeout(() => this.enableTagDescendants(false), 0);
  }

  private handleTagKeyboardSelection(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }

    const target = event.target;
    if (!(target instanceof Element) || !target.closest(NOTEBOOK_NAVIGATOR_TAG_SELECTOR)) {
      return;
    }

    window.setTimeout(() => this.enableTagDescendants(false), 0);
  }
}
