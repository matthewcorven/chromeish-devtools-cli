import CDP from "chrome-remote-interface";
import http from "http";

interface AgentEvent {
  type: string;
  payload: any;
  timestamp: number;
}

function emit(event: AgentEvent) {
  console.log(JSON.stringify(event));
}

// Schema catalog
const SCHEMA = {
  commands: [
    { action: "navigate", description: "Navigate the active page to a given URL" },
    { action: "eval", description: "Evaluate JavaScript in the page" },
    { action: "queryDom", description: "Query DOM node and return outerHTML" },
    { action: "screenshot", description: "Capture screenshot as base64" },
    { action: "describe", description: "Return supported commands and events" }
  ],
  events: [
    "info","error","console","network","performance",
    "navigate","eval","dom","screenshot"
  ]
};

async function checkBrowser(port = 9222): Promise<boolean> {
  return new Promise((resolve) => {
    http.get({ host: "localhost", port, path: "/json/version" }, (res) => {
      resolve(res.statusCode === 200);
    }).on("error", () => resolve(false));
  });
}

async function run() {
  const port = 9222;
  const ok = await checkBrowser(port);
  if (!ok) {
    emit({ type: "error", payload: { message: "Cannot connect to CDP" }, timestamp: Date.now() });
    process.exit(1);
  }

  let client: CDP.Client | null = null;
  try {
    client = await CDP({ port });
    const { Network, Page, Runtime, Console, DOM, Performance } = client;
    await Promise.all([
      Network.enable(), Page.enable(), Runtime.enable(),
      Console.enable(), DOM.enable(), Performance.enable()
    ]);
    emit({ type: "info", payload: "Connected to CDP", timestamp: Date.now() });

    Console.messageAdded(({ message }) => {
      emit({ type: "console", payload: message, timestamp: Date.now() });
    });
    Network.responseReceived(({ response }) => {
      emit({ type: "network", payload: { url: response.url, status: response.status }, timestamp: Date.now() });
    });

    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", async (chunk) => {
      const lines = chunk.trim().split("\n");
      for (const line of lines) {
        try {
          const cmd = JSON.parse(line);
          await handleCommand(cmd, { Page, Runtime, DOM });
        } catch (err) {
          emit({ type: "error", payload: { message: "Invalid command JSON" }, timestamp: Date.now() });
        }
      }
    });

    process.on("SIGINT", async () => {
      await client?.close();
      emit({ type: "info", payload: "Disconnected", timestamp: Date.now() });
      process.exit(0);
    });

  } catch (err) {
    emit({ type: "error", payload: { message: "CDP error", details: err }, timestamp: Date.now() });
    process.exit(1);
  }
}

async function handleCommand(cmd: any, { Page, Runtime, DOM }: { Page: any; Runtime: any; DOM: any }) {
  switch (cmd.action) {
    case "navigate":
      await Page.navigate({ url: cmd.url });
      await Page.loadEventFired();
      emit({ type: "navigate", payload: { url: cmd.url, status: "loaded" }, timestamp: Date.now() });
      break;
    case "eval":
      const result = await Runtime.evaluate({ expression: cmd.code });
      emit({ type: "eval", payload: { code: cmd.code, result: result.result.value }, timestamp: Date.now() });
      break;
    case "queryDom":
      const { root } = await DOM.getDocument();
      const node = await DOM.querySelector({ nodeId: root.nodeId, selector: cmd.selector });
      if (node.nodeId) {
        const html = await DOM.getOuterHTML({ nodeId: node.nodeId });
        emit({ type: "dom", payload: { selector: cmd.selector, html: html.outerHTML }, timestamp: Date.now() });
      } else {
        emit({ type: "dom", payload: { selector: cmd.selector, html: null }, timestamp: Date.now() });
      }
      break;
    case "screenshot":
      const screenshot = await Page.captureScreenshot({ format: cmd.format || "png" });
      emit({ type: "screenshot", payload: { data: screenshot.data }, timestamp: Date.now() });
      break;
    case "describe":
      emit({ type: "describe", payload: SCHEMA, timestamp: Date.now() });
      break;
    default:
      emit({ type: "error", payload: { message: "Unknown action" }, timestamp: Date.now() });
  }
}

run();
