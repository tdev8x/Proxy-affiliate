import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: { sunken: "#0B0F14", DEFAULT: "#121820", raised: "#1C2430" },
        border: { DEFAULT: "#27313C", strong: "#65778A" },
        content: { DEFAULT: "#F3F7FC", muted: "#ABB7C8", subtle: "#92A1B6" },
        accent: { DEFAULT: "#5AE4BC", hover: "#85F0CD", soft: "rgba(90,228,188,.11)", onAccent: "#08261D" },
        ok: { DEFAULT: "#5AE4BC", soft: "rgba(90,228,188,.10)" },
        warn: { DEFAULT: "#FFC46C", soft: "rgba(255,196,108,.11)" },
        danger: { DEFAULT: "#FC637F", hover: "#FF8297", soft: "rgba(252,99,127,.12)", onAccent: "#21070C", onSurface: "#FF8DA2", onSoft: "#FFB0BF" },
        info: { DEFAULT: "#619EF9", soft: "rgba(97,158,249,.13)", onSurface: "#87B9FF", onSoft: "#A9D0FF" },
      },
      borderRadius: { card: "0.875rem" },
      fontFamily: { sans: ["Inter", "Segoe UI", "system-ui", "Roboto", "sans-serif"] },
    },
  },
  plugins: [],
};
export default config;
