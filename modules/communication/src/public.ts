import { sampleWorkspace, populate } from "./sample.js";
import { knowledgeTools } from "./knowledge-contracts.js";
import { createServer, type IncomingMessage } from "node:http";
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
const requestLimit = 64 * 1024;
const envelope = z.record(z.string(), z.unknown()).brand<"BoundedRequest">();
async function requestBody(
  req: IncomingMessage,
): Promise<z.infer<typeof envelope> | 400 | 413 | undefined> {
  if (req.method !== "POST") return undefined;
  if (Number(req.headers["content-length"]) > requestLimit) return 413;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) return 400;
    size += chunk.length;
    if (size > requestLimit) return 413;
    chunks.push(chunk);
  }
  try {
    return envelope.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    return 400;
  }
}
const identity = member.extend({
  token: z.string().regex(/^[a-zA-Z0-9_-]{32,}$/),
});
const config = z
  .strictObject({
    database: z.string().min(1),
    port: z.number().int().min(0).max(65535),
    maxTurns: turnLimit,
    busyTimeoutMs: busyTimeout,
    members: z.array(identity),
    humans: z.array(identity).default([]),
  })
  .refine(
    ({ members, humans }) =>
      new Set([...members, ...humans].map((m) => m.token)).size ===
      members.length + humans.length,
  );
const catalog = Object.entries({ ...tools, ...knowledgeTools }).map(
  ([name, schema]) => ({
    name,
    inputSchema: z.toJSONSchema(schema, { io: "input", target: "draft-7" }),
  }),
);
export function serve(settings: () => unknown) {
  return start(settings);
}
function start(
  settings: () => unknown,
  sample?: ReturnType<typeof sampleWorkspace>,
) {
  const read = () => config.parse(settings());
  const initial = read();
  const store = openStore(
    initial.database,
    () => read().members,
    initial.maxTurns,
    initial.busyTimeoutMs,
  );
  if (sample) populate(store, sample);
  const http = createServer((req, res) => {
    const host = "127.0.0.1:" + String(req.socket.localPort);
    const api = req.url === "/api";
    const mcp = req.url === "/mcp";
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    if (
      req.headers.host !== host ||
      (req.headers.origin && (mcp || req.headers.origin !== "http://" + host))
    ) {
      res.writeHead(403).end();
      return;
    }
    if (!mcp && !api) {
      const path = req.url === "/" ? "/index.html" : (req.url ?? "");
      if (
        req.method !== "GET" ||
        !/^\/(?:index\.html|otter\.svg|assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2))$/.test(
          path,
        )
      ) {
        res.writeHead(404).end();
        return;
      }
      const type = path.endsWith(".js")
        ? "text/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : path.endsWith(".svg")
            ? "image/svg+xml"
            : path.endsWith(".woff2")
              ? "font/woff2"
              : "text/html; charset=utf-8";
      try {
        const content = readFileSync(
          new URL("../../dashboard/dist" + path, import.meta.url),
        );
        res
          .writeHead(200, {
            "Content-Type": type,
            "Content-Security-Policy":
              "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
          })
          .end(content);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    const identify = () => {
      const { members, humans } = read();
      const actor = (api ? humans : members).find(
        (m) => "Bearer " + m.token === req.headers.authorization,
      );
      return actor &&
        members.some(
          (m) =>
            m.user === actor.user &&
            m.org === actor.org &&
            m.project === actor.project,
        )
        ? actor
        : undefined;
    };
    const secret = (value: unknown) => {
      const { members, humans } = read();
      const text = JSON.stringify(value ?? {});
      return [...members, ...humans].some((m) => text.includes(m.token));
    };
    async function respond() {
      if (!identify()) {
        res.writeHead(401).end();
        return;
      }
      const body = await requestBody(req);
      if (typeof body === "number") {
        res.writeHead(body, { Connection: "close" }).end();
        return;
      }
      if (api) {
        if (
          !body ||
          !req.headers["content-type"]?.startsWith("application/json") ||
          secret(body)
        ) {
          res.writeHead(400).end();
          return;
        }
        const actor = identify();
        if (!actor) {
          res.writeHead(403).end();
          return;
        }
        try {
          const data = store.human(actor, body);
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify(data));
        } catch (error) {
          const status =
            error instanceof z.ZodError
              ? 400
              : error instanceof Error && "code" in error
                ? 503
                : 409;
          res.writeHead(status).end();
        }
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
          if (!actor || secret(params.arguments)) throw Error();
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
      await transport.handleRequest(req, res, body);
    }
    void respond().catch(() => {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    });
  });
  http.once("close", store.close);
  return http.listen(initial.port, "127.0.0.1");
}
if (import.meta.main && process.argv.includes("--sample")) {
  const sample = sampleWorkspace();
  const server = start(() => sample, sample);
  server.once("listening", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log(
        "Open this temporary sample session locally. Keep its link private.\nhttp://127.0.0.1:" +
          address.port +
          "/#token=" +
          sample.humans[0].token,
      );
  });
} else if (import.meta.main) {
  const path = process.env["OTTER_CONFIG"];
  if (!path) throw Error("Set OTTER_CONFIG to a private configuration file");
  serve(() => JSON.parse(readFileSync(path, "utf8")) as unknown);
}
