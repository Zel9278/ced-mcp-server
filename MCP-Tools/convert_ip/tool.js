function parseIpv4(input) {
  if (typeof input !== "string") {
    throw new Error("ip は文字列で指定してください。");
  }

  const normalized = input.trim();
  const parts = normalized.split(".");

  if (parts.length !== 4) {
    throw new Error("IPv4 は 192.168.1.1 のような4区切りで指定してください。");
  }

  const octets = parts.map((part) => {
    if (!/^\d+$/.test(part)) {
      throw new Error("IPv4 の各区切りは 0〜255 の整数で指定してください。");
    }

    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error("IPv4 の各区切りは 0〜255 の範囲で指定してください。");
    }

    return value;
  });

  return {
    normalized: octets.join("."),
    octets,
  };
}

export const definition = {
  name: "convert_ip",
  description: "IPv4 アドレスを 10進数一括表記・16進数・8進数へ変換します。",
  inputSchema: {
    type: "object",
    properties: {
      ip: {
        type: "string",
        description: "変換したい IPv4 アドレス。例: 142.250.196.14",
      },
    },
    required: ["ip"],
  },
};

export async function handler(args = {}) {
  const { normalized, octets } = parseIpv4(args.ip);

  const decimal =
    octets[0] * 256 ** 3 +
    octets[1] * 256 ** 2 +
    octets[2] * 256 +
    octets[3];

  const hexadecimal = `0x${decimal.toString(16).toUpperCase().padStart(8, "0")}`;
  const octalDotted = octets
    .map((octet) => `0${octet.toString(8).padStart(3, "0")}`)
    .join(".");
  const octalInteger = `0${decimal.toString(8)}`;

  const lines = [
    `IPv4: ${normalized}`,
    `10進数（一括）: ${decimal}`,
    `16進数（一括）: ${hexadecimal}`,
    `8進数（ドット区切り）: ${octalDotted}`,
    `8進数（一括）: ${octalInteger}`,
    "",
    `URL例: http://${decimal}`,
  ];

  return {
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

export default { definition, handler };
