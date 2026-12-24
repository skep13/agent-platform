import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_PORT = 4499;
const MODEL = "stand-in";
export const ANSWER = "Hello from the stand-in model.";
const ANSWERS_BY_ROLE = [
  ["route", '{"skill":"answer","reason":"stand-in"}'],
  ["decide whether", '{"split":false,"reason":"stand-in"}'],
  ["oversee", '{"verdict":"approve","notes":"stand-in"}'],
];

export function answerTo({ messages = [] }) {
  const instructions = messages[0]?.role === "system" ? String(messages[0].content) : "";
  return ANSWERS_BY_ROLE.find(([word]) => instructions.includes(word))?.[1] ?? ANSWER;
}

const messageOf = (answer) => ({ role: "assistant", ...(typeof answer === "string" ? { content: answer } : answer) });
const finishOf = ({ tool_calls: calls }) => (calls?.length ? "tool_calls" : "stop");

function sendStream(reply, message) {
  const parts = [{ delta: { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : {}) } }, { delta: {}, finish_reason: finishOf(message) }];
  reply.writeHead(200, { "content-type": "text/event-stream" });
  for (const part of parts) reply.write(`data: ${JSON.stringify({ model: MODEL, choices: [{ index: 0, ...part }] })}\n\n`);
  reply.end("data: [DONE]\n\n");
}

function sendJson(reply, status, body) {
  reply.writeHead(status, { "content-type": "application/json" });
  reply.end(JSON.stringify(body));
}

async function answer(request, reply, answerWith) {
  if (request.method === "GET" && request.url === "/v1/models") return sendJson(reply, 200, { object: "list", data: [{ id: MODEL, object: "model" }] });
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") return sendJson(reply, 404, { error: { message: "the stand-in has no such address" } });
  let body = "";
  for await (const part of request) body += part;
  const asked = JSON.parse(body);
  const message = messageOf(await answerWith(asked));
  if (asked.stream) return sendStream(reply, message);
  return sendJson(reply, 200, { model: MODEL, choices: [{ index: 0, finish_reason: finishOf(message), message }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
}

export function startStandIn({ host = "127.0.0.1", port = 0, answerWith = answerTo } = {}) {
  const server = createServer((request, reply) => {
    answer(request, reply, answerWith).catch((error) => sendJson(reply, 400, { error: { message: error.message } }));
  });
  return new Promise((done, failed) => {
    server.once("error", failed).listen(port, host, () => {
      const stop = () => {
        server.close();
        server.closeAllConnections();
      };
      done({ url: `http://${host}:${server.address().port}/v1`, stop });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { url } = await startStandIn({ host: process.env.STAND_IN_HOST, port: Number(process.argv[2] ?? DEFAULT_PORT) });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  console.log(`stand-in model: ${url}`);
}
