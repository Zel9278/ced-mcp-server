export const definition = {
  name: "get_datetime",
  description: "Get the current date and time. Optionally specify a timezone.",
  inputSchema: {
    type: "object",
    properties: {
      timezone: {
        type: "string",
        description: "IANA timezone name (e.g. 'Asia/Tokyo', 'America/New_York', 'UTC'). Defaults to UTC.",
      },
      format: {
        type: "string",
        enum: ["iso", "locale", "unix"],
        description: "Output format: 'iso' (ISO 8601), 'locale' (human-readable), 'unix' (timestamp). Defaults to 'iso'.",
      },
    },
    required: [],
  },
};

export async function handler(args = {}) {
  const { timezone = "UTC", format = "iso" } = args;

  const now = new Date();

  let result;
  if (format === "unix") {
    result = `Unix timestamp: ${Math.floor(now.getTime() / 1000)}`;
  } else if (format === "locale") {
    result = now.toLocaleString("ja-JP", { timeZone: timezone, hour12: false });
  } else {
    result = now.toLocaleString("sv-SE", { timeZone: timezone }).replace(" ", "T");
  }

  return {
    content: [
      {
        type: "text",
        text: `Current datetime (${timezone}): ${result}`,
      },
    ],
  };
}

export default { definition, handler };
