import { useEffect, useState } from "react";

import Text from "../../../../components/Text";
import { api, PendingStatus } from "../../../../services/apis/api";
import { DateFormatter } from "../../../../services/date";
import SettingLine from "../../SettingLine";
import { pendingText } from "./status";

import s from "./index.module.css";

// Refreshed while plays wait, a batch of 100 songs takes a few seconds
const REFRESH_MS = 30_000;

const num = (value: number) => (
  <span className="num">{value.toLocaleString()}</span>
);

// Shown under the import while full-privacy plays wait for their song details
export default function PendingLookup() {
  const [state, setState] = useState<PendingStatus | null>(null);

  useEffect(() => {
    let active = true;
    const load = () =>
      api
        .pendingStatus()
        .then(({ data }) => {
          if (active) {
            setState(data);
          }
        })
        .catch(console.error);
    load();
    const interval = setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  if (!state || state.phase === "done") {
    return null;
  }

  return (
    <div className={s.pending}>
      <h3 className={s.title}>Song details from Spotify</h3>
      <SettingLine
        left="Waiting for details"
        right={
          <>
            {num(state.songs)} {state.songs === 1 ? "song" : "songs"} ·{" "}
            {num(state.plays)} {state.plays === 1 ? "play" : "plays"}
            <span className={s.statusNote}>
              {pendingText(
                state.phase,
                state.until ? new Date(state.until) : null,
              )}
            </span>
          </>
        }
      />
      <SettingLine
        left="Spotify answered"
        right={
          <span className={s.statusNote}>
            {state.lastAnswerAt
              ? DateFormatter.toDateTime(new Date(state.lastAnswerAt))
              : "Not since the server started"}
          </span>
        }
      />
      <SettingLine
        left="Resolved since start"
        right={num(state.resolvedSinceStart)}
      />
      {state.error && (
        <Text className={s.note} size="small">
          Last error: {state.error}
        </Text>
      )}
    </div>
  );
}
