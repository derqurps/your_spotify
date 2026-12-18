// ==UserScript==
// @name         YourSpotify Collector
// @namespace    https://github.com/your_spotify
// @version      1.0.0
// @description  Collects track, album and artist metadata while you browse open.spotify.com and exports it for YourSpotify's import.
// @match        https://open.spotify.com/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

// Reads the JSON answers the web player receives (REST and GraphQL) and keeps
// every track, album and artist it finds. Nothing is sent anywhere: the data
// lives in Tampermonkey's storage until you export it.
(() => {
  "use strict";

  console.info("[YourSpotify collector] started on", location.href);

  const STORAGE_KEY = "ys-collector-v2";
  // Version 1 stored every full record under this key
  const LEGACY_KEY = "ys-collector-v1";
  const FORMAT = "your-spotify-collector";
  const VERSION = 1;
  const ID = /^[A-Za-z0-9]{22}$/;
  const MAX_DEPTH = 60;
  const SAVE_DELAY_MS = 1500;

  const KINDS = ["tracks", "albums", "artists"];

  const emptyState = () => ({
    seen: { tracks: {}, albums: {}, artists: {} },
    pending: { tracks: [], albums: [], artists: [] },
  });

  // A value already stored is kept; an empty one is filled in. So a partial
  // copy (an album inside a track) never overwrites a full one.
  const isEmpty = (value) =>
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0);

  const filledFields = (entity) =>
    Object.values(entity).filter((value) => !isEmpty(value)).length;

  // Version 1 kept every full record; those become the pending queue once
  const loadState = () => {
    try {
      const raw = GM_getValue(STORAGE_KEY, null);
      if (raw) {
        const parsed = JSON.parse(raw);
        const state = emptyState();
        for (const kind of KINDS) {
          state.seen[kind] = parsed.seen?.[kind] ?? {};
          state.pending[kind] = parsed.pending?.[kind] ?? [];
        }
        return state;
      }
      const legacy = GM_getValue(LEGACY_KEY, null);
      if (legacy) {
        const old = JSON.parse(legacy);
        const state = emptyState();
        for (const kind of KINDS) {
          for (const entity of Object.values(old[kind] ?? {})) {
            state.pending[kind].push(entity);
            state.seen[kind][entity.id] = filledFields(entity);
          }
        }
        GM_setValue(STORAGE_KEY, JSON.stringify(state));
        GM_deleteValue(LEGACY_KEY);
        return state;
      }
    } catch (error) {
      console.warn("[YourSpotify Collector] stored data unreadable", error);
    }
    return emptyState();
  };

  // seen: id -> filled fields, kept after sending so an id is not sent again.
  // pending: finds the local receiver has not accepted yet; cleared on success.
  let state = loadState();
  let saveTimer = null;
  let changed = false;

  const persist = () => {
    GM_setValue(STORAGE_KEY, JSON.stringify(state));
  };
  const countOf = (kind) => Object.keys(state.seen[kind]).length;
  const totalOf = () => KINDS.reduce((sum, kind) => sum + countOf(kind), 0);

  const updateBadge = () => {
    const badge = document.getElementById("ys-collector-badge");
    if (badge) {
      badge.textContent = `YS collector: ${totalOf()} · export`;
    }
  };

  // The local receiver (collector-receiver.mjs) that writes the SQLite file
  const RECEIVER_URL = "http://127.0.0.1:8765/collect";
  let sending = false;

  const scheduleSave = () => {
    if (saveTimer !== null) {
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persist();
      updateBadge();
      sendToReceiver();
    }, SAVE_DELAY_MS);
  };

  // Sends the pending finds. On success they leave the storage; a failed send
  // (receiver not running) keeps them for the next try.
  const sendToReceiver = () => {
    if (sending) {
      return;
    }
    // Snapshot the counts: finds added while the request is in flight stay queued
    const counts = {
      tracks: state.pending.tracks.length,
      albums: state.pending.albums.length,
      artists: state.pending.artists.length,
    };
    if (counts.tracks + counts.albums + counts.artists === 0) {
      return;
    }
    const batch = {
      format: FORMAT,
      version: VERSION,
      tracks: state.pending.tracks.slice(0, counts.tracks),
      albums: state.pending.albums.slice(0, counts.albums),
      artists: state.pending.artists.slice(0, counts.artists),
    };
    sending = true;
    GM_xmlhttpRequest({
      method: "POST",
      url: RECEIVER_URL,
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify(batch),
      timeout: 10_000,
      onload: (res) => {
        sending = false;
        if (res.status === 200) {
          for (const kind of KINDS) {
            state.pending[kind].splice(0, counts[kind]);
          }
          persist();
        } else {
          console.warn("[YourSpotify collector] receiver answered", res.status);
        }
      },
      onerror: () => {
        sending = false;
      },
      ontimeout: () => {
        sending = false;
      },
    });
  };

  const strOf = (value) =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  const numOf = (value) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;

  // The web player's GraphQL and REST answers name the same thing differently,
  // so the uri decides the kind; a REST object with only type and id is taken too
  const refOf = (obj, kind) => {
    if (!obj || typeof obj !== "object") {
      return null;
    }
    const match =
      typeof obj.uri === "string"
        ? /^spotify:(track|album|artist):([A-Za-z0-9]{22})$/.exec(obj.uri)
        : null;
    if (match) {
      return match[1] === kind ? { id: match[2] } : null;
    }
    if (obj.type === kind && typeof obj.id === "string" && ID.test(obj.id)) {
      return { id: obj.id };
    }
    return null;
  };

  const imagesOf = (obj) => {
    const list =
      (Array.isArray(obj.images) && obj.images) ||
      obj.coverArt?.sources ||
      obj.visuals?.avatarImage?.sources ||
      [];
    return list
      .filter((image) => typeof image?.url === "string")
      .map((image) => ({
        url: image.url,
        width: numOf(image.width),
        height: numOf(image.height),
      }));
  };

  const artistRefsOf = (obj) => {
    const list = Array.isArray(obj.artists)
      ? obj.artists
      : (obj.artists?.items ?? []);
    return list.map((artist) => refOf(artist, "artist")?.id).filter(Boolean);
  };


  const trackOf = (obj) => {
    const ref = refOf(obj, "track");
    const name = strOf(obj.name);
    if (!ref || !name) {
      return null;
    }
    const albumId = refOf(obj.album ?? obj.albumOfTrack, "album")?.id;
    const explicit =
      typeof obj.explicit === "boolean"
        ? obj.explicit
        : obj.contentRating?.label === "EXPLICIT"
          ? true
          : undefined;
    return {
      id: ref.id,
      name,
      uri: `spotify:track:${ref.id}`,
      durationMs:
        numOf(obj.duration_ms) ?? numOf(obj.duration?.totalMilliseconds),
      albumId,
      artistIds: [...new Set(artistRefsOf(obj))],
      isrc: strOf(obj.external_ids?.isrc),
      explicit,
      trackNumber: numOf(obj.track_number),
      discNumber: numOf(obj.disc_number),
    };
  };

  const albumOf = (obj) => {
    const ref = refOf(obj, "album");
    const name = strOf(obj.name);
    if (!ref || !name) {
      return null;
    }
    return {
      id: ref.id,
      name,
      uri: `spotify:album:${ref.id}`,
      albumType: strOf(obj.album_type),
      releaseDate: strOf(obj.release_date) ?? strOf(obj.date?.isoString),
      artistIds: [...new Set(artistRefsOf(obj))],
      images: imagesOf(obj),
    };
  };

  const artistOf = (obj) => {
    const ref = refOf(obj, "artist");
    const name = strOf(obj.name) ?? strOf(obj.profile?.name);
    if (!ref || !name) {
      return null;
    }
    const genres = Array.isArray(obj.genres)
      ? obj.genres.filter((g) => typeof g === "string")
      : undefined;
    return {
      id: ref.id,
      name,
      uri: `spotify:artist:${ref.id}`,
      genres,
      images: imagesOf(obj),
    };
  };

  // Queued only when the id is new or the copy has more filled fields than the
  // one sent before. The receiver fills empty fields the same way.
  const putEntity = (kind, entity) => {
    const count = filledFields(entity);
    const known = state.seen[kind][entity.id];
    if (known !== undefined && known >= count) {
      return false;
    }
    state.seen[kind][entity.id] = count;
    state.pending[kind].push(entity);
    return true;
  };

  const collect = (node, depth) => {
    if (depth > MAX_DEPTH || node === null || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        collect(item, depth + 1);
      }
      return;
    }
    const track = trackOf(node);
    if (track) {
      changed = putEntity("tracks", track) || changed;
    }
    const album = albumOf(node);
    if (album) {
      changed = putEntity("albums", album) || changed;
    }
    const artist = artistOf(node);
    if (artist) {
      changed = putEntity("artists", artist) || changed;
    }
    for (const value of Object.values(node)) {
      collect(value, depth + 1);
    }
  };

  const handleText = (text) => {
    // Cheap test first: most answers (images, scripts) have no catalogue data
    if (typeof text !== "string" || !text.includes("spotify:")) {
      return;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    changed = false;
    collect(json, 0);
    if (changed) {
      scheduleSave();
    }
  };

  const pageWindow = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;

  // The page's own request runs unchanged; its answer is read from a copy
  const originalFetch = pageWindow.fetch;
  pageWindow.fetch = function (...args) {
    const response = originalFetch.apply(this, args);
    response
      .then((res) => {
        const type = res.headers.get("content-type") ?? "";
        if (type.includes("json")) {
          return res.clone().text().then(handleText);
        }
        return undefined;
      })
      .catch(() => {});
    return response;
  };

  const XHR = pageWindow.XMLHttpRequest;
  const originalSend = XHR.prototype.send;
  XHR.prototype.send = function (...args) {
    this.addEventListener("load", () => {
      if (this.responseType === "" || this.responseType === "text") {
        handleText(this.responseText);
      }
    });
    return originalSend.apply(this, args);
  };

  const exportFile = () => {
    const data = {
      format: FORMAT,
      version: VERSION,
      exportedAt: new Date().toISOString(),
      // Only finds the local receiver has not accepted yet
      tracks: state.pending.tracks,
      albums: state.pending.albums,
      artists: state.pending.artists,
    };
    const blob = new Blob([JSON.stringify(data)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `your-spotify-collector-${new Date()
      .toISOString()
      .slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const clearData = () => {
    if (!confirm("Delete all collected Spotify metadata in this browser?")) {
      return;
    }
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    state = emptyState();
    persist();
    updateBadge();
  };

  GM_registerMenuCommand("Export collected data", exportFile);
  GM_registerMenuCommand("Delete collected data", clearData);

  // A small button in the corner shows the count, a click exports the file
  const addBadge = () => {
    if (document.getElementById("ys-collector-badge")) {
      return;
    }
    const badge = document.createElement("button");
    badge.id = "ys-collector-badge";
    badge.type = "button";
    badge.style.cssText =
      "position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:6px 10px;border:0;border-radius:6px;background:#1db954;color:#000;font:12px sans-serif;cursor:pointer;opacity:0.85";
    badge.addEventListener("click", exportFile);
    document.body.appendChild(badge);
    updateBadge();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addBadge);
  } else {
    addBadge();
  }

  // Finds left over from an earlier session go out now
  sendToReceiver();
})();
