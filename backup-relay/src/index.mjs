const SERVICE_NAME = "symbiotyc-d1-backup-relay";

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export default {
  async fetch (request) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse(200, {
        "status": "blocked",
        service: SERVICE_NAME,
        transfer_enabled: false,
        reason: "INDEPENDENT_DESTINATION_AND_STREAMING_PATH_NOT_VERIFIED"
      });
    }

    if (request.method === "POST" && url.pathname === "/v1/backups") {
      return jsonResponse(503, {
        error: {
          code: "BACKUP_TRANSFER_NOT_CONFIGURED",
          message: "No export source, independent destination, or verified streaming path is configured."
        }
      });
    }

    return jsonResponse(404, {
      error: { code: "NOT_FOUND", message: "The requested endpoint does not exist." }
    });
  }
};
