const form = document.querySelector("#composer");
const prompt = document.querySelector("#prompt");
const messages = document.querySelector("#messages");
const status = document.querySelector("#status");
const sendButton = document.querySelector("#send");
const stopButton = document.querySelector("#stop");
let current = null;

function message(author, content = "", kind = "") {
  const item = document.createElement("li");
  item.className = `message ${kind}`;
  const label = document.createElement("span");
  label.className = "author";
  label.textContent = author;
  const text = document.createElement("p");
  text.className = "answer";
  text.textContent = content;
  const note = document.createElement("p");
  note.className = "note";
  item.append(label, text, note);
  messages.append(item);
  return { text, note };
}

function showLatest() {
  document.querySelector("#composer").scrollIntoView({ block: "end" });
}

async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      let delimiter = pending.indexOf("\n\n");
      while (delimiter >= 0) {
        const event = pending.slice(0, delimiter);
        pending = pending.slice(delimiter + 2);
        const fields = event.split("\n");
        const name = fields.find(line => line.startsWith("event: "))?.slice(7);
        const data = fields.find(line => line.startsWith("data: "))?.slice(6);
        if (name && data) onEvent(name, JSON.parse(data));
        delimiter = pending.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = prompt.value.trim();
  if (!input || current) return;
  const controller = new AbortController();
  current = controller;
  sendButton.disabled = true;
  stopButton.hidden = false;
  prompt.value = "";
  status.textContent = "Отправляем запрос…";
  message("Ты", input, "user");
  const answer = message("Модель");
  showLatest();
  let terminal = false;

  function showError(detail) {
    const summary = answer.text.textContent ? "Ответ прерван" : "Ошибка";
    answer.note.textContent = `${summary}. ${detail}`;
    status.textContent = summary;
  }

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: input }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const failure = await response.json();
      if (response.status === 409) {
        answer.note.textContent = failure.message;
        status.textContent = "Модель занята";
        if (!prompt.value) prompt.value = input;
      } else {
        showError(failure.message);
      }
      return;
    }
    await readEvents(response, (type, data) => {
      if (type === "status") status.textContent = data.message;
      if (type === "token") {
        const nearBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80;
        answer.text.append(document.createTextNode(data.text));
        if (nearBottom) showLatest();
      }
      if (type === "done") {
        terminal = true;
        status.textContent = "Ответ готов";
      }
      if (type === "error") {
        terminal = true;
        showError(data.message);
      }
      if (type === "cancelled") {
        terminal = true;
        answer.note.textContent = data.message;
        status.textContent = "Генерация остановлена";
      }
    });
    if (!terminal) showError("Соединение закончилось до завершения ответа.");
  } catch (error) {
    if (controller.signal.aborted) {
      answer.note.textContent = "Генерация остановлена.";
      status.textContent = "Генерация остановлена";
    } else if (!terminal) {
      showError("Связь с приложением потеряна. Проверь, запущен ли сервер чата.");
    }
  } finally {
    current = null;
    sendButton.disabled = false;
    stopButton.hidden = true;
  }
});

stopButton.addEventListener("click", () => current?.abort());
window.addEventListener("pagehide", () => current?.abort());
