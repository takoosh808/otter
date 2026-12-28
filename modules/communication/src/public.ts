import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { member, tools, turnLimit, busyTimeout } from "./contracts.js";
import { openStore } from "./store.js";
const config = z.strictObject({
  database: z.string().min(1),
  port: z.number().int().min(0).max(65535),
  maxTurns: turnLimit,
  busyTimeoutMs: busyTimeout,
  members: z
    .array(member.extend({ token: z.string().regex(/^[a-zA-Z0-9_-]{32,}$/) }))
    .refine((ms) => new Set(ms.map((m) => m.token)).size === ms.length),
});
const catalog = Object.entries(tools).map(([name, schema]) => ({
  name,
  inputSchema: z.toJSONSchema(schema, { io: "input", target: "draft-7" }),
}));
export function serve(settings: () => unknown) {
  const read = () => config.parse(settings());
  const initial = read();
  const store = openStore(
    initial.database,
    () => read().members,
    initial.maxTurns,
    initial.busyTimeoutMs,
  );
  const http = createServer((req, res) => {
    if (
      req.url !== "/mcp" ||
      req.headers.origin ||
      req.headers.host !== "127.0.0.1:" + String(req.socket.localPort)
    ) {
      res.writeHead(403).end();
      return;
    }
    const identify = () =>
      read().members.find(
        (m) => "Bearer " + m.token === req.headers.authorization,
      );
    async function respond() {
      if (!identify()) {
        res.writeHead(401).end();
        return;
      }
      const server = new Server(
        { name: "otter", version: "1.0.0" },
        { capabilities: { tools: {} } },
      );
      const transport = new StreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      res.once("close", () => {
        void server.close();
      });
      server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: catalog,
      }));
      server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
        try {
          const actor = identify();
          if (
            !actor ||
            read().members.some((m) =>
              JSON.stringify(params.arguments ?? {}).includes(m.token),
            )
          )
            throw Error();
          const result = store.run(actor, {
            ...params.arguments,
            op: params.name,
          });
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Unavailable, invalid, unauthorized or stale request. Pause and recheck access and revision.",
              },
            ],
          };
        }
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    }
    void respond().catch(() => {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    });
  });
  http.once("close", store.close);
  return http.listen(initial.port, "127.0.0.1");
}
if (import.meta.main) {
  const path = process.env["OTTER_CONFIG"];
  if (!path) throw Error("Set OTTER_CONFIG to a private configuration file");
  serve(() => JSON.parse(readFileSync(path, "utf8")) as unknown);
}
