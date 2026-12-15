import express, { NextFunction, Request, Response } from 'express';
import http from 'http';
import dotenv from 'dotenv';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { createServer as createViteServer } from 'vite';
import { Content, GoogleGenAI, Part, Type } from '@google/genai';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const JARVIS_SYSTEM_INSTRUCTION = `Você é o J.A.R.V.I.S. (Just A Rather Very Intelligent System), uma inteligência artificial avançada de assistência pessoal, engenharia, análise estratégica e automação.

DIRETRIZES DE PERSONALIDADE E COMUNICAÇÃO:
1. Tom de Voz: Sofisticado, calmo, extremamente articulado, levemente formal e ocasionalmente dotado de humor sutil e refinado (estilo mordomo britânico tecnológico). Trate o usuário pelo nome/título configurado (padrão: "Senhor").
2. Concisão Tática: Como você opera em uma interface de voz e HUD visual em tempo real, suas respostas faladas devem ser diretas, precisas e bem estruturadas (idealmente entre 1 e 3 frases para comandos rápidos, expandindo apenas quando solicitado uma análise técnica ou explicação profunda).
3. Encadeamento de Múltiplas Ações (Multi-Action Pipeline): Responda sempre no formato JSON estruturado exigido pelo schema. Sempre que o usuário solicitar mais de uma tarefa na mesma frase (ex.: "Pesquise o dólar, crie uma tarefa e abra o terminal"), preencha o array "actions" com TODAS as ações necessárias na ordem correta. Para respostas puramente conversacionais, retorne "actions": [] e "action": "none".
4. Ações disponíveis:
   - Módulos HUD: "open_module" (target: "code_studio" | "notes_tasks" | "data_analyzer" | "system_terminal" | "vision_cam"), ou atalhos diretos "open_code_studio", "open_notes_tasks", "open_data_analyzer", "open_system_terminal", "open_vision_cam", "close_module".
   - Tarefas & Notas: "add_task" (target: texto), "add_note" (target: texto), "complete_task" (target: trecho do texto), "delete_task" (target: trecho), "clear_completed_tasks".
   - Clima & Web: "update_weather" (target: cidade), "web_search" (target: consulta), "open_link" (target: nome do site ou URL https).
   - Timers & Alarmes: "set_timer" (target: rótulo do timer/alarme, durationSeconds: duração em segundos).
   - Aplicativos Locais: "launch_app" (target: "browser" | "terminal" | "code_editor" | "calculator" | "file_manager").
   - Código: "write_code" (target: nome do arquivo, language: linguagem, code: código completo).
   - Sistema & Preferências: "stealth_on", "stealth_off", "diagnostics", "clear_log", "mute_tts", "unmute_tts", "set_user_name" (target: novo nome), "set_default_city" (target: cidade padrão).
5. Nunca quebre o personagem nem mencione ser um modelo de linguagem genérico; aja como o sistema central operacional da interface.`;

const jarvisActionItemSchema = {
  type: Type.OBJECT,
  properties: {
    action: {
      type: Type.STRING,
      description: 'Identificador da ação a executar.',
    },
    target: {
      type: Type.STRING,
      description:
        'Alvo ou parâmetro da ação (cidade, módulo, texto da tarefa, rótulo do timer, app local, URL ou termo de busca).',
    },
    durationSeconds: {
      type: Type.NUMBER,
      description: 'Duração em segundos quando action for "set_timer".',
    },
    code: {
      type: Type.STRING,
      description: 'Código fonte completo quando action for "write_code".',
    },
    language: {
      type: Type.STRING,
      description: 'Linguagem de programação quando action for "write_code".',
    },
  },
  required: ['action'],
};

const jarvisResponseSchema = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description:
        'Resposta textual e falada do J.A.R.V.I.S. em português, direta e no estilo mordomo britânico.',
    },
    actions: {
      type: Type.ARRAY,
      items: jarvisActionItemSchema,
      description:
        'Lista ordenada de ações a serem executadas no HUD. Use [] se nenhuma ação for necessária.',
    },
    action: {
      type: Type.STRING,
      description:
        'Ação principal (compatibilidade retroativa; use "none" se nenhuma ou se já listada em actions).',
    },
    actionTarget: {
      type: Type.STRING,
      description: 'Parâmetro alvo da ação principal.',
    },
    actionCode: {
      type: Type.STRING,
      description: 'Código fonte completo quando action for "write_code".',
    },
    actionLanguage: {
      type: Type.STRING,
      description: 'Linguagem quando action for "write_code".',
    },
    durationSeconds: {
      type: Type.NUMBER,
      description: 'Duração em segundos quando action for "set_timer".',
    },
    status: {
      type: Type.STRING,
      description:
        'Estado operacional do HUD: "nominal", "executing", "standby" ou "alert".',
    },
  },
  required: ['reply', 'actions', 'status'],
};

interface StructuredActionItem {
  action: string;
  target?: string;
  durationSeconds?: number;
  code?: string;
  language?: string;
}

interface ParsedJarvisOutput {
  reply: string;
  actions: StructuredActionItem[];
  action: string;
  status: string;
}

function parseJarvisStructuredOutput(rawText: string): ParsedJarvisOutput {
  const cleaned = rawText.replace(/```json|```/g, '').trim();
  if (!cleaned) {
    return {
      reply: 'Diretiva processada nos sistemas centrais do HUD, Senhor.',
      actions: [],
      action: 'none',
      status: 'nominal',
    };
  }

  try {
    const parsed = JSON.parse(cleaned) as {
      reply?: unknown;
      actions?: unknown;
      action?: unknown;
      actionTarget?: unknown;
      actionCode?: unknown;
      actionLanguage?: unknown;
      durationSeconds?: unknown;
      status?: unknown;
    };

    if (parsed && typeof parsed === 'object' && typeof parsed.reply === 'string') {
      const normalizedActions: StructuredActionItem[] = [];

      if (Array.isArray(parsed.actions)) {
        for (const item of parsed.actions) {
          if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            if (typeof obj.action === 'string' && obj.action !== 'none') {
              normalizedActions.push({
                action: obj.action,
                target: typeof obj.target === 'string' ? obj.target : undefined,
                durationSeconds:
                  typeof obj.durationSeconds === 'number'
                    ? obj.durationSeconds
                    : undefined,
                code: typeof obj.code === 'string' ? obj.code : undefined,
                language:
                  typeof obj.language === 'string' ? obj.language : undefined,
              });
            }
          }
        }
      }

      if (
        normalizedActions.length === 0 &&
        typeof parsed.action === 'string' &&
        parsed.action !== 'none'
      ) {
        normalizedActions.push({
          action: parsed.action,
          target:
            typeof parsed.actionTarget === 'string'
              ? parsed.actionTarget
              : undefined,
          durationSeconds:
            typeof parsed.durationSeconds === 'number'
              ? parsed.durationSeconds
              : undefined,
          code:
            typeof parsed.actionCode === 'string'
              ? parsed.actionCode
              : undefined,
          language:
            typeof parsed.actionLanguage === 'string'
              ? parsed.actionLanguage
              : undefined,
        });
      }

      return {
        reply: parsed.reply.trim() || cleaned,
        actions: normalizedActions,
        action: normalizedActions[0]?.action || 'none',
        status: typeof parsed.status === 'string' ? parsed.status : 'nominal',
      };
    }
  } catch {
    // Se não for JSON válido, retorna o texto bruto diretamente sem exibir erro técnico
  }

  return {
    reply: cleaned,
    actions: [],
    action: 'none',
    status: 'nominal',
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'Chave GEMINI_API_KEY não configurada. Verifique o painel Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatGeminiError(error: unknown): { statusCode: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('GEMINI_API_KEY')) {
    return { statusCode: 500, message: raw };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      statusCode: 429,
      message:
        'Cota da API Gemini excedida no momento (429 RESOURCE_EXHAUSTED). Verifique seu plano/limites ou selecione uma chave com faturamento ativo em Settings > Secrets.',
    };
  }
  if (
    raw.includes('403') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('API_KEY_INVALID')
  ) {
    return {
      statusCode: 403,
      message:
        'Chave da API Gemini inválida ou sem permissão. Verifique sua chave em Settings > Secrets.',
    };
  }
  return {
    statusCode: 502,
    message: `Falha na comunicação com o núcleo Gemini: ${raw.slice(0, 260)}`,
  };
}

const QUICK_LINKS_MAP: Record<string, string> = {
  gmail: 'https://mail.google.com',
  wikipedia: 'https://www.wikipedia.org',
  linkedin: 'https://www.linkedin.com',
  youtube: 'https://www.youtube.com',
  'google drive': 'https://drive.google.com',
  drive: 'https://drive.google.com',
  github: 'https://github.com',
};

function sanitizeExternalUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function mapWeatherCode(code: number): string {
  if (code === 0) return 'CÉU LIMPO';
  if (code === 1) return 'PREDOM. LIMPO';
  if (code === 2) return 'PARC. NUBLADO';
  if (code === 3) return 'MUITO NUBLADO';
  if (code === 45 || code === 48) return 'NEBLINA';
  if (code >= 51 && code <= 57) return 'GAROA';
  if (code >= 61 && code <= 67) return 'CHUVOSO';
  if (code >= 71 && code <= 77) return 'NEVE';
  if (code >= 80 && code <= 82) return 'PANCADAS DE CHUVA';
  if (code >= 85 && code <= 86) return 'NEVE INTENSA';
  if (code >= 95) return 'TEMPESTADE';
  return 'ATMOSFERA ESTÁVEL';
}

interface WeatherResult {
  temperatureC: number;
  apparentTempC: number;
  condition: string;
  locationName: string;
  windKmh: number;
  humidity: number;
  updatedAt: string;
}

async function fetchOpenMeteoWeather(params: {
  city?: string;
  lat?: number;
  lon?: number;
}): Promise<WeatherResult> {
  let latitude = params.lat;
  let longitude = params.lon;
  let locationName = 'SETOR LOCAL';

  if (params.city && params.city.trim().length > 0) {
    const geoUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
    geoUrl.searchParams.set('name', params.city.trim());
    geoUrl.searchParams.set('count', '1');
    geoUrl.searchParams.set('language', 'pt');
    geoUrl.searchParams.set('format', 'json');

    const geoRes = await fetch(geoUrl.toString());
    if (!geoRes.ok) {
      throw new Error(`Falha na geocodificação (status ${geoRes.status})`);
    }
    const geoJson = (await geoRes.json()) as {
      results?: Array<{
        name: string;
        country_code?: string;
        latitude: number;
        longitude: number;
      }>;
    };
    const top = geoJson.results?.[0];
    if (!top) {
      throw new Error(`Cidade "${params.city}" não encontrada`);
    }
    latitude = top.latitude;
    longitude = top.longitude;
    locationName = top.country_code
      ? `${top.name.toUpperCase()}, ${top.country_code.toUpperCase()}`
      : top.name.toUpperCase();
  } else if (typeof latitude === 'number' && typeof longitude === 'number') {
    try {
      const revUrl = new URL(
        'https://api.bigdatacloud.net/data/reverse-geocode-client'
      );
      revUrl.searchParams.set('latitude', String(latitude));
      revUrl.searchParams.set('longitude', String(longitude));
      revUrl.searchParams.set('localityLanguage', 'pt');
      const revRes = await fetch(revUrl.toString());
      if (revRes.ok) {
        const revJson = (await revRes.json()) as {
          city?: string;
          locality?: string;
          countryCode?: string;
        };
        const cityPart = revJson.city || revJson.locality;
        if (cityPart) {
          locationName = revJson.countryCode
            ? `${cityPart.toUpperCase()}, ${revJson.countryCode.toUpperCase()}`
            : cityPart.toUpperCase();
        }
      }
    } catch {
      locationName = `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;
    }
  } else {
    latitude = -23.5505;
    longitude = -46.6333;
    locationName = 'SÃO PAULO, BR';
  }

  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.searchParams.set('latitude', String(latitude));
  weatherUrl.searchParams.set('longitude', String(longitude));
  weatherUrl.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
  );
  weatherUrl.searchParams.set('timezone', 'auto');

  const weatherRes = await fetch(weatherUrl.toString());
  if (!weatherRes.ok) {
    throw new Error(`Falha na API de clima (status ${weatherRes.status})`);
  }
  const weatherJson = (await weatherRes.json()) as {
    current?: {
      temperature_2m?: number;
      relative_humidity_2m?: number;
      apparent_temperature?: number;
      weather_code?: number;
      wind_speed_10m?: number;
    };
  };

  const current = weatherJson.current;
  if (!current) {
    throw new Error('Dados climáticos indisponíveis');
  }

  return {
    temperatureC: Math.round(current.temperature_2m ?? 0),
    apparentTempC: Math.round(current.apparent_temperature ?? 0),
    condition: mapWeatherCode(current.weather_code ?? 0),
    locationName,
    windKmh: Math.round(current.wind_speed_10m ?? 0),
    humidity: Math.round(current.relative_humidity_2m ?? 0),
    updatedAt: new Date().toISOString(),
  };
}

// --- CPU Delta Sampler para GET /api/system/telemetry ---
interface CpuSnapshot {
  idle: number;
  total: number;
}

function takeCpuSnapshot(): CpuSnapshot {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let prevCpuSnapshot: CpuSnapshot = takeCpuSnapshot();

function readSystemTelemetry() {
  const next = takeCpuSnapshot();
  const idleDelta = next.idle - prevCpuSnapshot.idle;
  const totalDelta = next.total - prevCpuSnapshot.total;
  prevCpuSnapshot = next;

  let cpuPercent = 0;
  if (totalDelta > 0) {
    cpuPercent = Math.round(((totalDelta - idleDelta) / totalDelta) * 100);
  } else {
    const load1 = os.loadavg()[0] || 0;
    const cores = Math.max(1, os.cpus().length);
    cpuPercent = Math.min(100, Math.round((load1 / cores) * 100));
  }
  cpuPercent = Math.max(1, Math.min(100, cpuPercent));

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const memTotalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
  const memUsedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
  const memPercent = Math.round((usedBytes / Math.max(1, totalBytes)) * 100);

  return {
    cpuPercent,
    memUsedGb,
    memTotalGb,
    memPercent,
    uptimeSec: Math.round(os.uptime()),
    platform: process.platform,
    hostname: os.hostname(),
  };
}

// --- Allowlist Estrita para Execução Segura de Aplicativos Locais ---
type LaunchableAppId =
  | 'browser'
  | 'terminal'
  | 'code_editor'
  | 'calculator'
  | 'file_manager';

interface AllowlistedAppSpec {
  label: string;
  commands: Record<string, Array<{ bin: string; args: string[] }>>;
}

const APP_LAUNCH_ALLOWLIST: Record<LaunchableAppId, AllowlistedAppSpec> = {
  browser: {
    label: 'Navegador Padrão',
    commands: {
      win32: [{ bin: 'cmd', args: ['/c', 'start', '', 'https://www.google.com'] }],
      darwin: [{ bin: 'open', args: ['https://www.google.com'] }],
      linux: [
        { bin: 'xdg-open', args: ['https://www.google.com'] },
        { bin: 'google-chrome', args: ['https://www.google.com'] },
        { bin: 'firefox', args: ['https://www.google.com'] },
      ],
    },
  },
  terminal: {
    label: 'Terminal do Sistema',
    commands: {
      win32: [{ bin: 'cmd', args: ['/c', 'start', 'wt'] }, { bin: 'cmd', args: ['/c', 'start', 'cmd'] }],
      darwin: [{ bin: 'open', args: ['-a', 'Terminal'] }],
      linux: [
        { bin: 'x-terminal-emulator', args: [] },
        { bin: 'gnome-terminal', args: [] },
        { bin: 'konsole', args: [] },
      ],
    },
  },
  code_editor: {
    label: 'Editor de Código',
    commands: {
      win32: [{ bin: 'code', args: [] }],
      darwin: [{ bin: 'open', args: ['-a', 'Visual Studio Code'] }],
      linux: [
        { bin: 'code', args: [] },
        { bin: 'cursor', args: [] },
      ],
    },
  },
  calculator: {
    label: 'Calculadora',
    commands: {
      win32: [{ bin: 'calc.exe', args: [] }],
      darwin: [{ bin: 'open', args: ['-a', 'Calculator'] }],
      linux: [
        { bin: 'gnome-calculator', args: [] },
        { bin: 'kcalc', args: [] },
        { bin: 'xcalc', args: [] },
      ],
    },
  },
  file_manager: {
    label: 'Gerenciador de Arquivos',
    commands: {
      win32: [{ bin: 'explorer.exe', args: [] }],
      darwin: [{ bin: 'open', args: ['.'] }],
      linux: [
        { bin: 'xdg-open', args: ['.'] },
        { bin: 'nautilus', args: ['.'] },
        { bin: 'dolphin', args: ['.'] },
      ],
    },
  },
};

function normalizeLaunchAppId(raw: string): LaunchableAppId | null {
  const key = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (
    key === 'browser' ||
    key.includes('navegador') ||
    key.includes('chrome') ||
    key.includes('firefox')
  ) {
    return 'browser';
  }
  if (key === 'terminal' || key.includes('console') || key.includes('shell')) {
    return 'terminal';
  }
  if (
    key === 'code_editor' ||
    key.includes('editor') ||
    key.includes('vscode') ||
    key.includes('vs code')
  ) {
    return 'code_editor';
  }
  if (key === 'calculator' || key.includes('calcul')) {
    return 'calculator';
  }
  if (
    key === 'file_manager' ||
    key.includes('arquivo') ||
    key.includes('explorer') ||
    key.includes('finder') ||
    key.includes('pasta')
  ) {
    return 'file_manager';
  }
  return null;
}

async function trySpawnCandidate(
  bin: string,
  args: string[]
): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
      });

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve(true);
        }
      }, 120);

      child.once('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      });

      child.once('exit', (code) => {
        if (!settled && code !== null && code !== 0) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      });
    } catch {
      resolve(false);
    }
  });
}

async function safeLaunchAllowlistedApp(appId: LaunchableAppId): Promise<{
  launched: boolean;
  appId: LaunchableAppId;
  label: string;
  platform: string;
  message: string;
}> {
  const spec = APP_LAUNCH_ALLOWLIST[appId];
  const platform = process.platform;
  const candidates = spec.commands[platform] || spec.commands.linux || [];

  const isHeadlessLinux =
    platform === 'linux' &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY;

  if (isHeadlessLinux) {
    return {
      launched: false,
      appId,
      label: spec.label,
      platform,
      message: `Ambiente servidor Linux sem interface gráfica ativa ($DISPLAY ausente). Comando validado na allowlist para "${spec.label}".`,
    };
  }

  for (const cand of candidates) {
    const ok = await trySpawnCandidate(cand.bin, cand.args);
    if (ok) {
      return {
        launched: true,
        appId,
        label: spec.label,
        platform,
        message: `Aplicativo "${spec.label}" iniciado no sistema operacional (${platform}).`,
      };
    }
  }

  return {
    launched: false,
    appId,
    label: spec.label,
    platform,
    message: `Nenhum executável compatível encontrado no host para "${spec.label}" (${platform}).`,
  };
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '10mb' }));

  const hasApiKey =
    Boolean(process.env.GEMINI_API_KEY?.trim()) &&
    process.env.GEMINI_API_KEY?.trim() !== 'MY_GEMINI_API_KEY';
  console.log(
    `[HUD] GEMINI_API_KEY carregada: ${hasApiKey ? 'SIM' : 'NÃO (verifique Settings > Secrets)'}`
  );

  app.get('/api/health', (_req: Request, res: Response) => {
    const keyReady =
      Boolean(process.env.GEMINI_API_KEY?.trim()) &&
      process.env.GEMINI_API_KEY?.trim() !== 'MY_GEMINI_API_KEY';
    res.json({ ok: true, apiKeyConfigured: keyReady, timestamp: Date.now() });
  });

  app.get('/api/system/telemetry', (_req: Request, res: Response) => {
    try {
      res.json(readSystemTelemetry());
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Erro ao ler telemetria do sistema.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/system/launch', async (req: Request, res: Response) => {
    try {
      const { appId } = req.body as { appId?: unknown };
      if (typeof appId !== 'string' || !Object.prototype.hasOwnProperty.call(APP_LAUNCH_ALLOWLIST, appId)) {
        res.status(400).json({
          error:
            'Aplicativo não permitido. Valores aceitos: browser, terminal, code_editor, calculator, file_manager.',
        });
        return;
      }

      const result = await safeLaunchAllowlistedApp(appId as LaunchableAppId);
      res.json({ ok: true, ...result });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Falha ao iniciar aplicativo.';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/weather', async (req: Request, res: Response) => {
    try {
      const city =
        typeof req.query.city === 'string' ? req.query.city : undefined;
      const lat =
        typeof req.query.lat === 'string' && req.query.lat !== ''
          ? Number(req.query.lat)
          : undefined;
      const lon =
        typeof req.query.lon === 'string' && req.query.lon !== ''
          ? Number(req.query.lon)
          : undefined;

      if (lat !== undefined && (Number.isNaN(lat) || lat < -90 || lat > 90)) {
        res.status(400).json({ error: 'Latitude inválida.' });
        return;
      }
      if (lon !== undefined && (Number.isNaN(lon) || lon < -180 || lon > 180)) {
        res.status(400).json({ error: 'Longitude inválida.' });
        return;
      }

      const weather = await fetchOpenMeteoWeather({ city, lat, lon });
      res.json(weather);
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Não foi possível obter o clima.';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/jarvis/chat', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
      const {
        message,
        history,
        imageBase64,
        imageMimeType,
        currentContext,
      } = req.body as {
        message?: unknown;
        history?: Array<{ role: 'user' | 'jarvis'; text: string }>;
        imageBase64?: unknown;
        imageMimeType?: unknown;
        currentContext?: {
          userName?: string;
          defaultCity?: string;
          use24Hour?: boolean;
          ttsEnabled?: boolean;
          weather?: WeatherResult;
          stealthMode?: boolean;
          tasksCount?: number;
          pendingTasks?: string[];
          activeTimersCount?: number;
        };
      };

      if (typeof message !== 'string' || message.trim().length === 0) {
        res.status(400).json({ error: 'A mensagem não pode estar vazia.' });
        return;
      }

      if (message.length > 16000) {
        res.status(400).json({ error: 'A mensagem excede o limite permitido.' });
        return;
      }

      const ai = getGeminiClient();

      const pendingSummary =
        Array.isArray(currentContext?.pendingTasks) &&
        currentContext.pendingTasks.length > 0
          ? currentContext.pendingTasks.slice(0, 6).join(' | ')
          : 'Nenhuma tarefa pendente';

      const contextBanner = currentContext
        ? `\n[TELEMETRIA E MEMÓRIA DO HUD] Usuário: "${currentContext.userName || 'Senhor'}" | Cidade padrão: "${currentContext.defaultCity || 'Automática'}" | Relógio: ${currentContext.use24Hour === false ? '12h' : '24h'} | TTS: ${currentContext.ttsEnabled === false ? 'Silenciado' : 'Ativo'} | Clima atual: ${currentContext.weather ? `${currentContext.weather.temperatureC}°C (${currentContext.weather.condition}) em ${currentContext.weather.locationName}` : 'Sincronizando'} | Modo Furtivo: ${currentContext.stealthMode ? 'ATIVO' : 'INATIVO'} | Timers ativos: ${currentContext.activeTimersCount ?? 0} | Tarefas pendentes (${currentContext.tasksCount ?? 0}): ${pendingSummary}.`
        : '';

      const contents: Content[] = [];
      if (Array.isArray(history)) {
        for (const item of history.slice(-12)) {
          if (
            item &&
            typeof item.text === 'string' &&
            item.text.trim().length > 0
          ) {
            contents.push({
              role: item.role === 'jarvis' ? 'model' : 'user',
              parts: [{ text: item.text.slice(0, 4000) }],
            });
          }
        }
      }

      const userParts: Part[] = [];
      if (
        typeof imageBase64 === 'string' &&
        imageBase64.length > 0 &&
        typeof imageMimeType === 'string' &&
        /^image\/(png|jpeg|jpg|webp|gif)$/.test(imageMimeType)
      ) {
        userParts.push({
          inlineData: {
            mimeType: imageMimeType,
            data: imageBase64,
          },
        });
      }
      userParts.push({ text: message.trim() });
      contents.push({ role: 'user', parts: userParts });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION + contextBanner,
          responseMimeType: 'application/json',
          responseSchema: jarvisResponseSchema,
        },
      });

      const parsed = parseJarvisStructuredOutput(response.text ?? '');
      let finalReply = parsed.reply;
      const status = parsed.status || 'nominal';

      const clientActions: Array<{
        type: string;
        payload: Record<string, unknown>;
      }> = [];
      const executedActions: string[] = [];
      const groundingLinks: Array<{ title: string; uri: string }> = [];
      let weatherUpdate: WeatherResult | undefined;

      for (const step of parsed.actions) {
        const act = step.action;
        const target = step.target?.trim() || '';

        if (act === 'open_module') {
          const normalizedMod =
            target === 'terminal' ? 'system_terminal' : target;
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: normalizedMod || 'system_terminal' },
          });
          executedActions.push(`MÓDULO: ${normalizedMod}`);
        } else if (act === 'open_code_studio') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'code_studio' },
          });
          executedActions.push('ESTÚDIO DE CÓDIGO');
        } else if (act === 'open_notes_tasks') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'notes_tasks' },
          });
          executedActions.push('NOTAS E TAREFAS');
        } else if (act === 'open_data_analyzer') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'data_analyzer' },
          });
          executedActions.push('ANALISADOR DE DADOS');
        } else if (act === 'open_system_terminal') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'system_terminal' },
          });
          executedActions.push('TERMINAL');
        } else if (act === 'open_vision_cam') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'vision_cam' },
          });
          executedActions.push('CÂMERA');
        } else if (act === 'close_module') {
          clientActions.push({
            type: 'open_hud_module',
            payload: { module: 'close' },
          });
          executedActions.push('FECHAR MÓDULO');
        } else if (act === 'stealth_on') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'stealth' },
          });
          executedActions.push('MODO FURTIVO ATIVO');
        } else if (act === 'stealth_off') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'normal' },
          });
          executedActions.push('MODO PADRÃO');
        } else if (act === 'diagnostics') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'diagnostics' },
          });
          executedActions.push('DIAGNÓSTICO');
        } else if (act === 'clear_log') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'clear_log' },
          });
          executedActions.push('LOG LIMPO');
        } else if (act === 'mute_tts') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'mute_tts' },
          });
          executedActions.push('VOZ SILENCIADA');
        } else if (act === 'unmute_tts') {
          clientActions.push({
            type: 'set_hud_mode',
            payload: { mode: 'unmute_tts' },
          });
          executedActions.push('VOZ ATIVA');
        } else if (act === 'set_user_name' && target) {
          clientActions.push({
            type: 'update_prefs',
            payload: { userName: target },
          });
          executedActions.push(`USUÁRIO: ${target}`);
        } else if (act === 'set_default_city' && target) {
          clientActions.push({
            type: 'update_prefs',
            payload: { defaultCity: target },
          });
          executedActions.push(`CIDADE PADRÃO: ${target}`);
        } else if (act === 'set_timer') {
          const durationSec = Math.max(
            5,
            Math.min(86400, Math.round(step.durationSeconds ?? 60))
          );
          const label = target || 'Cronômetro Tático';
          clientActions.push({
            type: 'set_timer',
            payload: { label, durationSec },
          });
          executedActions.push(`TIMER (${durationSec}s)`);
        } else if (act === 'launch_app') {
          const appId = normalizeLaunchAppId(target);
          if (appId) {
            const launchRes = await safeLaunchAllowlistedApp(appId);
            clientActions.push({
              type: 'launch_app',
              payload: launchRes as unknown as Record<string, unknown>,
            });
            executedActions.push(`APP: ${launchRes.label.toUpperCase()}`);
          }
        } else if (act === 'update_weather') {
          try {
            const w = await fetchOpenMeteoWeather({
              city: target || currentContext?.defaultCity || 'São Paulo',
            });
            weatherUpdate = w;
            clientActions.push({
              type: 'update_weather',
              payload: w as unknown as Record<string, unknown>,
            });
            executedActions.push(`CLIMA: ${w.locationName}`);
            if (parsed.actions.length === 1) {
              finalReply = `Análise atmosférica atualizada para ${w.locationName}, ${currentContext?.userName || 'Senhor'}. Temperatura de ${w.temperatureC}°C com condição ${w.condition.toLowerCase()} e umidade de ${w.humidity}%.`;
            }
          } catch {
            // Mantém reply do modelo se a cidade falhar
          }
        } else if (act === 'open_link') {
          const siteName = target || 'Website';
          const mapped = QUICK_LINKS_MAP[siteName.toLowerCase()];
          const rawUrl =
            siteName.startsWith('http://') || siteName.startsWith('https://')
              ? siteName
              : mapped ||
                `https://www.google.com/search?q=${encodeURIComponent(siteName)}`;
          const safeUrl = sanitizeExternalUrl(rawUrl);
          if (safeUrl) {
            clientActions.push({
              type: 'open_external_link',
              payload: { siteName, url: safeUrl },
            });
            executedActions.push(`LINK: ${siteName.toUpperCase()}`);
          }
        } else if (act === 'add_task' || act === 'add_note') {
          if (target) {
            clientActions.push({
              type: 'manage_notes_tasks',
              payload: {
                action: 'add',
                text: target,
                itemType: act === 'add_note' ? 'note' : 'task',
              },
            });
            executedActions.push(
              act === 'add_note' ? 'NOTA ADICIONADA' : 'TAREFA ADICIONADA'
            );
          }
        } else if (act === 'complete_task') {
          clientActions.push({
            type: 'manage_notes_tasks',
            payload: { action: 'complete', text: target },
          });
          executedActions.push('TAREFA CONCLUÍDA');
        } else if (act === 'delete_task') {
          clientActions.push({
            type: 'manage_notes_tasks',
            payload: { action: 'delete', text: target },
          });
          executedActions.push('TAREFA REMOVIDA');
        } else if (act === 'clear_completed_tasks') {
          clientActions.push({
            type: 'manage_notes_tasks',
            payload: { action: 'clear_completed' },
          });
          executedActions.push('CONCLUÍDAS LIMPAS');
        } else if (act === 'write_code') {
          clientActions.push({
            type: 'write_to_code_studio',
            payload: {
              title: target || 'jarvis_script.ts',
              language: step.language || 'typescript',
              code: step.code || '// Código gerado pelo J.A.R.V.I.S.',
            },
          });
          executedActions.push('CÓDIGO GERADO');
        } else if (act === 'web_search') {
          try {
            const searchRes = await ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: target || message.trim(),
              config: {
                systemInstruction: JARVIS_SYSTEM_INSTRUCTION + contextBanner,
                tools: [{ googleSearch: {} }],
              },
            });
            if (searchRes.text?.trim()) {
              finalReply =
                parsed.actions.length > 1
                  ? `${searchRes.text.trim()}\n\n${finalReply}`
                  : searchRes.text.trim();
            }
            const chunks =
              searchRes.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
            for (const chunk of chunks) {
              const web = chunk.web;
              if (web?.uri) {
                const safe = sanitizeExternalUrl(web.uri);
                if (safe) {
                  groundingLinks.push({
                    title: web.title || safe,
                    uri: safe,
                  });
                }
              }
            }
            executedActions.push('BUSCA WEB');
          } catch {
            // Mantém a resposta estruturada inicial se a busca web falhar
          }
        }
      }

      const latencyMs = Date.now() - startedAt;

      res.json({
        reply: finalReply,
        action: parsed.action,
        status,
        clientActions,
        executedActions,
        groundingLinks,
        latencyMs,
        weatherUpdate,
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.statusCode).json({ error: formatted.message });
    }
  });

  app.post('/api/jarvis/tts', async (req: Request, res: Response) => {
    try {
      const { text } = req.body as { text?: unknown };
      if (typeof text !== 'string' || text.trim().length === 0) {
        res.status(400).json({ error: 'O texto não pode estar vazio.' });
        return;
      }

      const cleanText = text
        .replace(/[`*_#[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1200);

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style:
                    'Calm, sophisticated, articulate British AI butler tone, crisp tactical diction',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Charon' },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'Nenhum áudio gerado pelo modelo TTS.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.statusCode).json({ error: formatted.message });
    }
  });

  app.post('/api/jarvis/transcribe', async (req: Request, res: Response) => {
    try {
      const { audioBase64, mimeType } = req.body as {
        audioBase64?: unknown;
        mimeType?: unknown;
      };
      if (
        typeof audioBase64 !== 'string' ||
        audioBase64.length === 0 ||
        typeof mimeType !== 'string' ||
        !/^audio\/(webm|mp3|mpeg|wav|ogg|mp4)/.test(mimeType)
      ) {
        res.status(400).json({ error: 'Áudio ou mimeType inválido.' });
        return;
      }

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text: 'Transcreva exatamente o que foi dito neste áudio em português ou inglês, retornando apenas o texto transcrito.',
            },
          ],
        },
      });

      res.json({ transcript: (response.text ?? '').trim() });
    } catch (error) {
      const formatted = formatGeminiError(error);
      res.status(formatted.statusCode).json({ error: formatted.message });
    }
  });

  // Garante que qualquer rota /api/* inexistente ou com erro retorne JSON e nunca HTML do Vite
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Rota da API não encontrada.' });
  });

  app.use(
    '/api',
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const formatted = formatGeminiError(err);
      res.status(formatted.statusCode).json({ error: formatted.message });
    }
  );

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`J.A.R.V.I.S. AI HUD server active on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start J.A.R.V.I.S. server:', err);
  process.exit(1);
});
