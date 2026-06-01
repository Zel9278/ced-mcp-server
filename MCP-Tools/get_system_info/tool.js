import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { mkdir, readFile, writeFile } from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HISTORY_DIR = path.join(__dirname, "history");
const HISTORY_FILE = path.join(HISTORY_DIR, "system_info_history.jsonl");
const AUTO_RECORD_INTERVAL_MS = Number(process.env.SYSTEM_INFO_HISTORY_INTERVAL_MS ?? 60000);
const HISTORY_MAX_ITEMS = Number(process.env.SYSTEM_INFO_HISTORY_MAX_ITEMS ?? 32);
let autoRecorderStarted = false;
let previousCpuTimes = null;

export const definition = {
  name: "get_system_info",
  description:
    "実行中のマシンのOS・CPU・GPU・メモリ・ネットワーク情報を取得し、履歴を保存します。サーバー起動中は自動記録も行います。",
  inputSchema: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: ["all", "os", "cpu", "gpu", "memory", "network", "history"],
        description: "取得するカテゴリ。省略時は all（全項目）。history で履歴を表示。",
      },
      history_limit: {
        type: "number",
        description: "history 指定時に返す件数（1〜50）。未指定時は 10。",
      },
    },
    required: [],
  },
};

function formatBytes(bytes) {
  const gb = bytes / (1024 ** 3);
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / (1024 ** 2)).toFixed(0)} MB`;
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return [d && `${d}日`, h && `${h}時間`, `${m}分`].filter(Boolean).join(" ");
}

function clampHistoryLimit(value) {
  const n = Number(value ?? 10);
  if (!Number.isFinite(n)) return 10;
  return Math.max(1, Math.min(50, Math.trunc(n)));
}

function getOsSnapshot() {
  return {
    type: os.type(),
    release: os.release(),
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    uptime_seconds: os.uptime(),
  };
}

function getCpuSnapshot() {
  const cpus = os.cpus();
  const currentTimes = cpus.map((cpu) => ({ ...cpu.times }));
  let usagePercent = null;

  if (previousCpuTimes && previousCpuTimes.length === currentTimes.length) {
    let idleDelta = 0;
    let totalDelta = 0;

    currentTimes.forEach((times, i) => {
      const prev = previousCpuTimes[i];
      const idle = times.idle - prev.idle;
      const total = Object.values(times).reduce((sum, value) => sum + value, 0)
        - Object.values(prev).reduce((sum, value) => sum + value, 0);
      idleDelta += idle;
      totalDelta += total;
    });

    if (totalDelta > 0) usagePercent = Number(((1 - idleDelta / totalDelta) * 100).toFixed(1));
  }

  previousCpuTimes = currentTimes;

  return {
    model: cpus[0]?.model.trim() ?? "不明",
    cores: cpus.length,
    speed_mhz: cpus[0]?.speed ?? 0,
    loadavg: os.loadavg(),
    usage_percent: usagePercent,
  };
}

function getMemorySnapshot() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return { total_bytes: total, used_bytes: used, free_bytes: free };
}

async function getGpuSnapshot() {
  if (process.platform !== "win32") {
    return [{ name: "GPU情報取得は現在 Windows のみ対応", adapter_ram_bytes: null, usage_percent: null }];
  }

  let nvidiaUsageByName = new Map();
  try {
    const { stdout } = await execFileAsync("nvidia-smi", [
      "--query-gpu=name,utilization.gpu",
      "--format=csv,noheader,nounits",
    ], { windowsHide: true });

    for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
      const [name, usage] = line.split(",").map((part) => part.trim());
      nvidiaUsageByName.set(name, Number(usage));
    }
  } catch {}

  try {
    const command = [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress",
    ];
    const { stdout } = await execFileAsync("powershell.exe", command, { windowsHide: true });
    const parsed = JSON.parse(stdout.trim() || "[]");
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items.map((gpu) => ({
      name: gpu.Name ?? "不明",
      adapter_ram_bytes: gpu.AdapterRAM ?? null,
      driver_version: gpu.DriverVersion ?? null,
      usage_percent: nvidiaUsageByName.get(gpu.Name) ?? null,
    }));
  } catch (err) {
    return [{ name: `GPU情報取得失敗: ${err.message}`, adapter_ram_bytes: null, usage_percent: null }];
  }
}

function getNetworkSnapshot() {
  const result = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.internal) continue;
      result.push({ name, address: addr.address, family: addr.family });
    }
  }
  return result;
}

async function createSnapshot() {
  return {
    timestamp: new Date().toISOString(),
    os: getOsSnapshot(),
    cpu: getCpuSnapshot(),
    gpu: await getGpuSnapshot(),
    memory: getMemorySnapshot(),
    network: getNetworkSnapshot(),
  };
}

async function saveSnapshot(snapshot) {
  await mkdir(HISTORY_DIR, { recursive: true });
  const current = await readHistory(Number.isFinite(HISTORY_MAX_ITEMS) && HISTORY_MAX_ITEMS > 0 ? HISTORY_MAX_ITEMS : 32);
  const next = [...current, snapshot].slice(-(Number.isFinite(HISTORY_MAX_ITEMS) && HISTORY_MAX_ITEMS > 0 ? HISTORY_MAX_ITEMS : 32));
  await writeFile(HISTORY_FILE, `${next.map((item) => JSON.stringify(item)).join("\n")}\n`, "utf8");
}

async function startAutoRecorder() {
  if (autoRecorderStarted || !Number.isFinite(AUTO_RECORD_INTERVAL_MS) || AUTO_RECORD_INTERVAL_MS <= 0) return;
  autoRecorderStarted = true;

  const record = async () => {
    try {
      await saveSnapshot(await createSnapshot());
    } catch (err) {
      console.error(`system info auto-record failed: ${err.message}`);
    }
  };

  await record();
  const timer = setInterval(record, AUTO_RECORD_INTERVAL_MS);
  timer.unref?.();
}

async function readHistory(limit) {
  try {
    const raw = await readFile(HISTORY_FILE, "utf8");
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .slice(-limit)
      .map((line) => JSON.parse(line));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

function getOsInfo(snapshot) {
  return [
    "【OS】",
    `  種別    : ${snapshot.type} ${snapshot.release}`,
    `  プラットフォーム: ${snapshot.platform} (${snapshot.arch})`,
    `  ホスト名: ${snapshot.hostname}`,
    `  稼働時間: ${formatUptime(snapshot.uptime_seconds)}`,
  ];
}

function getCpuInfo(snapshot) {
  return [
    "【CPU】",
    `  モデル  : ${snapshot.model}`,
    `  コア数  : ${snapshot.cores} コア`,
    `  クロック: ${snapshot.speed_mhz} MHz`,
    `  使用率  : ${snapshot.usage_percent == null ? "計測中" : `${snapshot.usage_percent}%`}`,
    `  ロード平均 (1/5/15分): ${snapshot.loadavg.map((v) => v.toFixed(2)).join(" / ")}`,
  ];
}

function getGpuInfo(gpus) {
  const lines = ["【GPU】"];
  for (const gpu of gpus) {
    lines.push(`  名前    : ${gpu.name}`);
    if (gpu.adapter_ram_bytes != null) lines.push(`  VRAM    : ${formatBytes(gpu.adapter_ram_bytes)}`);
    if (gpu.usage_percent != null) lines.push(`  使用率  : ${gpu.usage_percent}%`);
    if (gpu.driver_version) lines.push(`  Driver  : ${gpu.driver_version}`);
  }
  return lines;
}

function getMemoryInfo(snapshot) {
  const pct = ((snapshot.used_bytes / snapshot.total_bytes) * 100).toFixed(1);
  return [
    "【メモリ】",
    `  合計  : ${formatBytes(snapshot.total_bytes)}`,
    `  使用中: ${formatBytes(snapshot.used_bytes)} (${pct}%)`,
    `  空き  : ${formatBytes(snapshot.free_bytes)}`,
  ];
}

function getNetworkInfo(items) {
  const lines = ["【ネットワーク】"];
  for (const item of items) lines.push(`  ${item.name}: ${item.address} (${item.family})`);
  if (lines.length === 1) lines.push("  外部インターフェースなし");
  return lines;
}

function formatHistory(items) {
  if (items.length === 0) return ["履歴はまだありません。"];

  return items.flatMap((item, index) => {
    const gpuNames = item.gpu.map((gpu) => gpu.name).join(", ");
    const usedPct = ((item.memory.used_bytes / item.memory.total_bytes) * 100).toFixed(1);
    return [
      `【履歴 ${index + 1}】 ${item.timestamp}`,
      `  CPU : ${item.cpu.model} / ${item.cpu.cores} コア / 使用率 ${item.cpu.usage_percent == null ? "計測中" : `${item.cpu.usage_percent}%`}`,
      `  GPU : ${gpuNames}`,
      `  RAM : ${formatBytes(item.memory.used_bytes)} / ${formatBytes(item.memory.total_bytes)} (${usedPct}%)`,
      "",
    ];
  });
}

export async function handler(args = {}) {
  await startAutoRecorder();
  const category = args.category ?? "all";

  if (category === "history") {
    const history = await readHistory(clampHistoryLimit(args.history_limit));
    return { content: [{ type: "text", text: formatHistory(history).join("\n").trim() }] };
  }

  const snapshot = await createSnapshot();
  await saveSnapshot(snapshot);

  const sections = [];
  if (category === "all" || category === "os") sections.push(...getOsInfo(snapshot.os));
  if (category === "all" || category === "cpu") sections.push(...(sections.length ? [""] : []), ...getCpuInfo(snapshot.cpu));
  if (category === "all" || category === "gpu") sections.push(...(sections.length ? [""] : []), ...getGpuInfo(snapshot.gpu));
  if (category === "all" || category === "memory") sections.push(...(sections.length ? [""] : []), ...getMemoryInfo(snapshot.memory));
  if (category === "all" || category === "network") sections.push(...(sections.length ? [""] : []), ...getNetworkInfo(snapshot.network));

  return { content: [{ type: "text", text: sections.join("\n") }] };
}

export default { definition, handler };

// モジュール読込時に自動記録を開始。0 以下を設定すると無効化できます。
await startAutoRecorder();






