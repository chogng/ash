using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "share", worker = (
      compatibilityDate = "2026-06-01",
      modules = [(name = "worker.mjs", esModule = embed "worker.mjs")],
      bindings = [
        (name = "ASH_SHARE_MODE", text = "private"),
        (name = "SHARES", durableObjectNamespace = (className = "Share")),
      ],
      durableObjectNamespaces = [(
        className = "Share",
        uniqueKey = "ash-private-shares-v2",
        enableSql = true,
      )],
      durableObjectStorage = (localDisk = "data"),
    )),
    (name = "data", disk = (path = "data", writable = true)),
  ],
  sockets = [(name = "http", address = "127.0.0.1:8791", service = "share", http = ())],
);
