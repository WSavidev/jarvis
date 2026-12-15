export type HudModuleId =
  | 'code_studio'
  | 'notes_tasks'
  | 'data_analyzer'
  | 'system_terminal'
  | 'vision_cam'
  | 'workspace_dir';

export type WorkspaceCategory =
  | 'Documentos'
  | 'Vídeos'
  | 'Músicas'
  | 'Programas'
  | 'Downloads'
  | 'Imagens';

export type LaunchableAppId =
  | 'browser'
  | 'terminal'
  | 'code_editor'
  | 'calculator'
  | 'file_manager';

export interface WeatherData {
  temperatureC: number;
  apparentTempC: number;
  condition: string;
  locationName: string;
  windKmh: number;
  humidity: number;
  updatedAt: string;
}

export interface GroundingLink {
  title: string;
  uri: string;
}

export interface QuickLinkAction {
  siteName: string;
  url: string;
}

export interface NoteTaskItem {
  id: string;
  text: string;
  type: 'note' | 'task';
  completed: boolean;
  createdAt: string;
}

export interface CodeStudioState {
  title: string;
  language: string;
  code: string;
}

export interface CodeSnippetItem {
  id: string;
  title: string;
  language: string;
  code: string;
  updatedAt: string;
}

export interface CodeStudioPersistence {
  current: CodeStudioState;
  snippets: CodeSnippetItem[];
}

export interface HudTimerItem {
  id: string;
  label: string;
  durationSec: number;
  remainingSec: number;
  endsAt: number;
}

export interface HudPrefs {
  defaultCity: string;
  use24Hour: boolean;
  ttsEnabled: boolean;
  userName: string;
}

export interface SystemTelemetry {
  cpuPercent: number;
  memUsedGb: number;
  memTotalGb: number;
  memPercent: number;
  uptimeSec: number;
  platform: string;
  hostname: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'jarvis' | 'system';
  text: string;
  timestamp: string;
  groundingLinks?: GroundingLink[];
  quickLinkAction?: QuickLinkAction;
  executedActions?: string[];
  imagePreview?: string;
}

export interface HudClientAction {
  type:
    | 'update_weather'
    | 'open_external_link'
    | 'open_hud_module'
    | 'manage_notes_tasks'
    | 'set_hud_mode'
    | 'write_to_code_studio'
    | 'set_timer'
    | 'launch_app'
    | 'update_prefs';
  payload: Record<string, unknown>;
}

export interface JarvisChatResponse {
  reply: string;
  action?: string;
  status?: string;
  clientActions: HudClientAction[];
  executedActions?: string[];
  groundingLinks: GroundingLink[];
  latencyMs: number;
  weatherUpdate?: WeatherData;
}

export interface QuickLinkItem {
  id: string;
  label: string;
  url: string;
  category: string;
}

export type ReactorState = 'idle' | 'listening' | 'processing' | 'speaking' | 'alert';
