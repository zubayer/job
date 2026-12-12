import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "media",
  theme: {
    extend: {
      colors: {
        accent: { DEFAULT: "#12545A", hover: "#0E4449", soft: "#E6F0F0", ink: "#0B3A3E" },
        ink: { DEFAULT: "#16191D", muted: "#4A525C", faint: "#6B7480" },
        line: "#E3E6EA",
        canvas: "#F6F7F8",
      },
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
      },
      maxWidth: { feed: "1100px" },
    },
  },
  plugins: [],
} satisfies Config;
