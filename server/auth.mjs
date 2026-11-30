/**
 * Fail-closed owner admission for fde-kb-builder DSH HTTP endpoints.
 *
 * Supports both DSH >= 0.2.3 (WebServer passes admitted `peer` as 3rd handler arg
 * for `auth: "required"` routes) and legacy DSH <= 0.2.2 (`connection.admit` /
 * `connection.requestRejection`).
 */
function normalizeStatus(value) {
  const status = Number(value);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403;
}

function checkPeer(peer, { allowLegacyOperatorPeer = false } = {}) {
  if (!peer || typeof peer !== "object") {
    return { ok: false, status: 403 };
  }
  if (peer.signal?.aborted) {
    return { ok: false, status: 401 };
  }
  if ("principal" in peer) {
    return peer.principal?.kind === "owner" ? { ok: true } : { ok: false, status: 403 };
  }
  return allowLegacyOperatorPeer ? { ok: true } : { ok: false, status: 403 };
}

export function ownerAdmission(connection, req, peer) {
  try {
    if (peer !== undefined) {
      return checkPeer(peer, { allowLegacyOperatorPeer: false });
    }
    if (!connection) {
      return { ok: false, status: 403 };
    }
    if (typeof connection.admit === "function") {
      const admission = connection.admit(req);
      if (!admission || typeof admission !== "object") {
        return { ok: false, status: 403 };
      }
      if ("rejection" in admission) {
        return { ok: false, status: normalizeStatus(admission.rejection) };
      }
      return checkPeer(admission.peer, { allowLegacyOperatorPeer: true });
    }
    if (typeof connection.requestRejection === "function") {
      const rejection = connection.requestRejection(req);
      if (rejection === undefined) return { ok: true };
      return { ok: false, status: normalizeStatus(rejection) };
    }
    return { ok: false, status: 403 };
  } catch (error) {
    return { ok: false, status: 403, error };
  }
}
