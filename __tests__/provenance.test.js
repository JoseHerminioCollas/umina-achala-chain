import { jest } from "@jest/globals";
import { isBurned, itemOfSerial, mintOfSerial, readDisplay, readProvenance } from "../src/provenance.js";

describe("provenance helpers (umina-achala-chain#29)", () => {
  const env = { HCS_TOPIC_ID: "0.0.3003", UMINA_TOKEN_ID: "0.0.2002", ACHALA_TOKEN_ID: "0.0.2003" };

  test("readProvenance returns the events of HCS_TOPIC_ID", async () => {
    const read = jest.fn(async () => [{ event: "MINT" }]);
    expect(await readProvenance(env, read)).toEqual({ events: [{ event: "MINT" }] });
    expect(read).toHaveBeenCalledWith("0.0.3003");
  });

  test("readProvenance turns a read error into one problem", async () => {
    const read = async () => {
      throw new Error("HCS topic 0.0.3003 was not found on the mirror node");
    };
    expect(await readProvenance(env, read)).toEqual({
      problem: "cannot read HCS_TOPIC_ID 0.0.3003: HCS topic 0.0.3003 was not found on the mirror node",
    });
  });

  test("readDisplay reads HCS_DISPLAY_TOPIC_ID the same way (#43)", async () => {
    const read = jest.fn(async () => [{ event: "LISTED" }]);
    expect(await readDisplay({ HCS_DISPLAY_TOPIC_ID: "0.0.3004" }, read)).toEqual({ events: [{ event: "LISTED" }] });
    expect(read).toHaveBeenCalledWith("0.0.3004");
    const failing = async () => {
      throw new Error("not found");
    };
    expect(await readDisplay({ HCS_DISPLAY_TOPIC_ID: "0.0.3004" }, failing)).toEqual({
      problem: "cannot read HCS_DISPLAY_TOPIC_ID 0.0.3004: not found",
    });
  });

  const at = (seq, event) => ({ sequence_number: seq, event });
  const events = [
    at(1, { event: "MINT", token_id: "0.0.2002", umina_id: "UMINA-2026-CH-01", serials: ["1"] }),
    at(2, { event: "MINT", token_id: "0.0.2003", achala_id: "ACHALA-2026-RI-01", serials: ["1"] }),
    at(3, { event: "MINT", token_id: "0.0.2002", umina_id: "UMINA-2026-CH-02", serials: ["2"] }),
    at(4, { event: "BURN", token_id: "0.0.2002", serials: ["2"] }),
  ];

  test("mintOfSerial and isBurned find a serial's MINT and BURN, by token", () => {
    expect(mintOfSerial(events, "0.0.2003", "1").sequence_number).toBe(2);
    expect(mintOfSerial(events, "0.0.2002", 1).sequence_number).toBe(1);
    expect(mintOfSerial(events, "0.0.2002", "9")).toBeUndefined();
    expect(isBurned(events, "0.0.2002", "2")).toBe(true);
    expect(isBurned(events, "0.0.2003", "2")).toBe(false);
  });

  test("itemOfSerial gives the item ID from the MINT, and refuses no MINT or a burned serial", () => {
    expect(itemOfSerial(events, "umina", "0.0.2002", "1")).toEqual({ problems: [], itemId: "UMINA-2026-CH-01" });
    expect(itemOfSerial(events, "achala", "0.0.2003", "1")).toEqual({ problems: [], itemId: "ACHALA-2026-RI-01" });
    expect(itemOfSerial(events, "achala", "0.0.2003", "5").problems).toEqual([
      "Achala 0.0.2003/5 has no MINT event on the provenance topic",
    ]);
    expect(itemOfSerial(events, "umina", "0.0.2002", "2").problems).toEqual(["Umiña 0.0.2002/2 is burned"]);
  });
});
