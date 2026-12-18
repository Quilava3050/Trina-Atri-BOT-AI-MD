import { randomUUID } from "node:crypto";
import { AIRich } from "./MessageBuilderV4.7.js";

const createProgressMessage = async (sock, chat, quoted, title, stages, state) => {
  const builder = new AIRich(sock, {
    dynamic: false,
    unsupportedTypeAlert: false
  })
    .setTitle(title)
    .setResponseId(state.responseId)
    .setBotResponseId(state.botResponseId);

  builder.addSection({
    view_model: {
      __typename: "GenAISingleLayoutViewModel",
      primitive: {
        __typename: "GenAIBotProgressStatusPrimitive",
        title: state.finished
          ? "Selesai"
          : state.failed
            ? "Proses gagal"
            : stages[state.current],
        is_in_progress: !state.finished && !state.failed,
        icon: "THINKING"
      }
    }
  });

  const message = await builder.build(chat, {
    quoted,
    includesUnifiedResponse: true,
    includesSubmessages: false,
    forwarded: true,
    notification: false
  });
  const richResponse = message.message.botForwardedMessage.message.richResponseMessage;
  const unifiedResponse = JSON.parse(
    Buffer.from(richResponse.unifiedResponse.data, "base64").toString("utf8")
  );
  unifiedResponse.embedded_screens = [{
    __typename: "FOAUnifiedResponseEmbeddedScreen",
    title: title,
    content: [{
      __typename: "FOAEmbeddedScreenContentTabbed",
      tabs: [{
        __typename: "FOAUnifiedResponseTab",
        id: "steps",
        tab_header: "Steps",
        sections: [],
        step_entries: stages.map((stage, index) => ({
          __typename: "GenAIStepThoughtEntry",
          header: stage,
          body: state.failed && index === state.current
            ? "Gagal"
            : state.finished || index < state.current
              ? "Selesai"
              : index === state.current
                ? state.detail || "Sedang diproses"
                : "Menunggu"
        }))
      }]
    }]
  }];
  richResponse.unifiedResponse.data = Buffer.from(
    JSON.stringify(unifiedResponse)
  ).toString("base64");

  return { builder, message };
};

export const createAiStepProgress = async (sock, chat, quoted, title, stages) => {
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new Error("Progress AI Rich memerlukan minimal satu tahap.");
  }

  const state = {
    responseId: randomUUID(),
    botResponseId: randomUUID(),
    current: 0,
    detail: "",
    finished: false,
    failed: false
  };
  let messageKey;

  const send = async () => {
    const { builder, message } = await createProgressMessage(
      sock,
      chat,
      quoted,
      title,
      stages,
      state
    );
    if (!messageKey) {
      await sock.relayMessage(chat, message.message, {
        messageId: message.key.id
      });
      messageKey = message.key;
      return;
    }
    await builder.sendEdit(chat, messageKey.id, { msg: message.message });
  };

  await send();

  return {
    async update(index, detail = "") {
      if (!Number.isInteger(index) || index < 0 || index >= stages.length) {
        throw new RangeError("Tahap progress AI Rich tidak valid.");
      }
      state.current = index;
      state.detail = String(detail || "");
      state.finished = false;
      state.failed = false;
      await send();
    },
    async complete() {
      state.finished = true;
      state.failed = false;
      state.current = stages.length - 1;
      state.detail = "";
      await send();
    },
    async fail() {
      state.failed = true;
      state.finished = false;
      await send();
    }
  };
};
