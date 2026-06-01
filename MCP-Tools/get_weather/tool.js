const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const WEATHER_URL = "https://api.open-meteo.com/v1/forecast";

const WMO_CODES = {
  0: "快晴", 1: "晴れ", 2: "一部曇り", 3: "曇り",
  45: "霧", 48: "霧（着氷性）",
  51: "霧雨（弱）", 53: "霧雨", 55: "霧雨（強）",
  61: "雨（弱）", 63: "雨", 65: "雨（強）",
  71: "雪（弱）", 73: "雪", 75: "雪（強）", 77: "雪粒",
  80: "にわか雨（弱）", 81: "にわか雨", 82: "にわか雨（激しい）",
  85: "にわか雪（弱）", 86: "にわか雪（強）",
  95: "雷雨", 96: "雷雨＋ひょう", 99: "雷雨＋大粒ひょう",
};

export const definition = {
  name: "get_weather",
  description: "指定した都市の現在の天気と今後7日間の予報を取得します。APIキー不要。",
  inputSchema: {
    type: "object",
    properties: {
      city: {
        type: "string",
        description: "都市名（日本語・英語どちらでも可）。例: 東京、Osaka、New York",
      },
    },
    required: ["city"],
  },
};

export async function handler(args) {
  const { city } = args;

  // --- ジオコーディング ---
  // Open-Meteo のDBは英語表記が基本なので、日本語で見つからなければ
  // alternate_names（別名）を含む検索に切り替える
  async function geocode(query) {
    const res = await fetch(
      `${GEOCODING_URL}?name=${encodeURIComponent(query)}&count=1&language=ja`
    ).catch((e) => { throw new Error(`ジオコーディング失敗: ${e.message}`); });
    if (!res.ok) throw new Error(`Geocoding API error: ${res.status}`);
    const data = await res.json();
    return data.results?.[0] ?? null;
  }

  let place = await geocode(city);

  // 日本語入力で見つからなかった場合、末尾の「市/区/町/村/都/道/府/県」を除いて再試行
  if (!place && /[　-鿿]/.test(city)) {
    const trimmed = city.replace(/[市区町村都道府県]$/, "");
    if (trimmed !== city) place = await geocode(trimmed);
  }

  if (!place) {
    return {
      content: [{ type: "text", text: `「${city}」が見つかりませんでした。英語の都市名でも試してみてください（例: Osaka、Tokyo）。` }],
    };
  }

  const { latitude, longitude, name, country } = place;

  // --- 天気取得（5xx は1回リトライ）---
  const params = new URLSearchParams({
    latitude, longitude,
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone: "auto",
    forecast_days: "7",
  });

  const weatherUrl = `${WEATHER_URL}?${params}`;
  let weatherRes = await fetch(weatherUrl)
    .catch((e) => { throw new Error(`天気取得失敗: ${e.message}`); });

  if (weatherRes.status >= 500) {
    await new Promise((r) => setTimeout(r, 1500));
    weatherRes = await fetch(weatherUrl)
      .catch((e) => { throw new Error(`天気取得失敗（リトライ後）: ${e.message}`); });
  }

  if (!weatherRes.ok) {
    const body = await weatherRes.text().catch(() => "");
    throw new Error(`Weather API error ${weatherRes.status}: ${body.slice(0, 200)}`);
  }

  let w;
  try {
    w = await weatherRes.json();
  } catch {
    throw new Error("Weather API のレスポンスが不正な形式でした。しばらく後に再試行してください。");
  }
  const c = w.current;

  const lines = [
    `📍 ${name}（${country}）の天気`,
    ``,
    `【現在】`,
    `  天気: ${WMO_CODES[c.weather_code] ?? `コード ${c.weather_code}`}`,
    `  気温: ${c.temperature_2m}°C（体感 ${c.apparent_temperature}°C）`,
    `  湿度: ${c.relative_humidity_2m}%`,
    `  風速: ${c.wind_speed_10m} km/h`,
    `  降水量: ${c.precipitation} mm`,
    ``,
    `【7日間予報】`,
    ...w.daily.time.map((date, i) => {
      const cond = WMO_CODES[w.daily.weather_code[i]] ?? `コード ${w.daily.weather_code[i]}`;
      return `  ${date}  ${cond}  🌡${w.daily.temperature_2m_min[i]}〜${w.daily.temperature_2m_max[i]}°C  🌧${w.daily.precipitation_sum[i]}mm`;
    }),
  ];

  return {
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

export default { definition, handler };
