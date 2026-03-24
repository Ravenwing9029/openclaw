import { describe, expect, it, vi } from "vitest";
import plugin from "./index.js";

describe("ankicli plugin registration", () => {
  it("registers the expected initial tool surface", () => {
    const registerTool = vi.fn();
    const api = {
      registerTool,
    };

    plugin.register(api as never);

    expect(registerTool).toHaveBeenCalledTimes(10);
    expect(registerTool.mock.calls.map((call) => call[1])).toEqual([
      { name: "anki_collection_info" },
      { name: "anki_deck_list" },
      { name: "anki_model_list" },
      { name: "anki_search_notes" },
      { name: "anki_search_cards" },
      { name: "anki_note_get" },
      { name: "anki_note_add" },
      { name: "anki_note_update" },
      { name: "anki_card_suspend" },
      { name: "anki_card_unsuspend" },
    ]);
  });
});
