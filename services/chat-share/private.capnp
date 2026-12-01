using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "chat-share", worker = (
      compatibilityDate = "2026-11-27",
      modules = [(name = "worker.mjs", esModule = embed "worker.mjs")],
      bindings = [
        (name = "ASH_SHARE_MODE", text = "private"),
        (name = "SHARES", durableObjectNamespace = (className = "ConversationShare")),
      ],
      durableObjectNamespaces = [(
        className = "ConversationShare",
        uniqueKey = "ash-private-chat-shares-v1",
        enableSql = true,
      )],
      durableObjectStorage = (localDisk = "data"),
    )),
    (name = "data", disk = (path = "data", writable = true)),
  ],
  sockets = [(name = "http", address = "127.0.0.1:8791", service = "chat-share", http = ())],
);
