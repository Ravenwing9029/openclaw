import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { registerAnkiCliTools } from "./src/ankicli-tool.js";

export default definePluginEntry({
  id: "ankicli",
  name: "Anki CLI",
  description: "Thin OpenClaw tool adapter over ankicli --json.",
  register(api: OpenClawPluginApi) {
    registerAnkiCliTools(api);
  },
});
