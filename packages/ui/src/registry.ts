import { m2PanelContributions } from './panels/m2';
import { m3PanelContributions } from './panels/m3';
import { m4PanelContributions } from './panels/m4';
import { m5PanelContributions } from './panels/m5';

export type UiSlotLocation =
  | 'left-rail'
  | 'top-toolbar'
  | 'inspector-panel'
  | 'tools-hub'
  | 'modal';

export interface UiToolSlot {
  readonly id: string;
  readonly labelKey: string;
  readonly iconName: string;
  readonly group: 'edit' | 'annotate' | 'forms' | 'protect' | 'convert' | 'workflow';
  readonly slot: UiSlotLocation;
  readonly order: number;
  readonly shortcut?: string;
}

export interface UiPanelContribution {
  readonly id: string;
  readonly milestone: 'm1' | 'm2' | 'm3' | 'm4' | 'm5';
  readonly titleKey: string;
  readonly slot: UiSlotLocation;
  readonly tools: readonly UiToolSlot[];
  readonly render?: (props: Record<string, unknown>) => unknown;
}

export class UiExtensionRegistry {
  private readonly panels = new Map<string, UiPanelContribution>();

  constructor(initialContributions: readonly UiPanelContribution[] = []) {
    for (const item of initialContributions) {
      this.registerPanel(item);
    }
  }

  registerPanel(contribution: UiPanelContribution): void {
    this.panels.set(contribution.id, contribution);
  }

  unregisterPanel(id: string): void {
    this.panels.delete(id);
  }

  getPanels(slot?: UiSlotLocation): UiPanelContribution[] {
    const all = Array.from(this.panels.values());
    return slot ? all.filter((p) => p.slot === slot) : all;
  }

  getTools(slot?: UiSlotLocation): UiToolSlot[] {
    const tools: UiToolSlot[] = [];
    for (const panel of this.panels.values()) {
      for (const tool of panel.tools) {
        if (!slot || tool.slot === slot) {
          tools.push(tool);
        }
      }
    }
    return tools.sort((a, b) => a.order - b.order);
  }
}

export function createDefaultUiRegistry(): UiExtensionRegistry {
  return new UiExtensionRegistry([
    ...m2PanelContributions,
    ...m3PanelContributions,
    ...m4PanelContributions,
    ...m5PanelContributions,
  ]);
}

export const defaultUiRegistry = createDefaultUiRegistry();
