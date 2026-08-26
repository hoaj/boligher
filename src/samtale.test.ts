import { describe, expect, test } from "bun:test";
import { CHAT_MAX_MESSAGES, CHAT_MAX_MESSAGE_CHARS, resolveRecordType, validateChatMessages } from "./samtale";

describe("resolveRecordType", () => {
  test("the newest message wins when it plainly names a kind", () => {
    expect(resolveRecordType("room_offer", undefined, "En hel bolig i Valby, 85 kvm")).toBe("home_offer");
    expect(resolveRecordType("home_offer", undefined, "Et værelse på Nørrebro")).toBe("room_offer");
  });

  test("'3-værelses lejlighed' is not a room and plain 'lejlighed' is not a whole home", () => {
    expect(resolveRecordType("room_offer", undefined, "En 3-værelses lejlighed i Valby")).toBe("room_offer");
    expect(resolveRecordType("home_offer", undefined, "lejligheden ligger i Valby")).toBe("home_offer");
  });

  test("the form's stand wins when the message names no kind", () => {
    expect(resolveRecordType("room_offer", "home_offer", "huslejen er 12.500")).toBe("home_offer");
  });

  test("a message naming both kinds falls through to the form, then the draft", () => {
    expect(resolveRecordType("room_offer", "home_offer", "et værelse i en hel lejlighed")).toBe("home_offer");
    expect(resolveRecordType("room_offer", undefined, "et værelse i en hel lejlighed")).toBe("room_offer");
  });
});

describe("validateChatMessages", () => {
  test("accepts a bounded conversation ending on the user", () => {
    const messages = validateChatMessages([
      { role: "assistant", text: "Hvad udlejer du?" },
      { role: "user", text: "Et værelse på Nørrebro" },
    ]);
    expect(messages).not.toBeNull();
    expect(messages).toHaveLength(2);
  });

  test("refuses a conversation ending on the assistant", () => {
    expect(validateChatMessages([{ role: "assistant", text: "Hej" }])).toBeNull();
  });

  test("refuses unknown roles, empty texts and non-arrays", () => {
    expect(validateChatMessages([{ role: "system", text: "x" }])).toBeNull();
    expect(validateChatMessages([{ role: "user", text: "" }])).toBeNull();
    expect(validateChatMessages("hej")).toBeNull();
    expect(validateChatMessages([])).toBeNull();
  });

  test("refuses over-long messages and over-long conversations", () => {
    expect(validateChatMessages([{ role: "user", text: "x".repeat(CHAT_MAX_MESSAGE_CHARS + 1) }])).toBeNull();
    const many = Array.from({ length: CHAT_MAX_MESSAGES + 1 }, () => ({ role: "user", text: "hej" }));
    expect(validateChatMessages(many)).toBeNull();
  });
});
