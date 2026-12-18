import { UploadFile } from "@mui/icons-material";
import { Button, CircularProgress } from "@mui/material";
import { useRef, useState } from "react";

import Text from "../../../../components/Text";
import { api, CollectorImportResult } from "../../../../services/apis/api";

import s from "./index.module.css";

const num = (value: number) => value.toLocaleString();

// Imports a file the browser collector (userscript) exported. Nothing is
// requested from Spotify; the file only adds what the database lacks.
export default function Collector() {
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CollectorImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onImport = async () => {
    if (!file) {
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const { data } = await api.doImportCollector(file);
      setResult(data);
    } catch (err: any) {
      const code = err?.response?.data?.code;
      setError(
        code === "NOT_A_COLLECTOR_FILE" || code === "NOT_A_COLLECTOR_SQLITE"
          ? "This is not a file from the YourSpotify collector."
          : "The file could not be imported.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <Text className={s.import} size="normal" greyed>
        Import the JSON export or the SQLite file of the YourSpotify Collector
        userscript. It adds the songs, albums and artists collected while
        browsing Spotify that are missing here. Nothing already stored is
        changed, and no Spotify request is made.
      </Text>
      {/* A real button, so the keyboard can open the file picker too */}
      <input
        ref={fileInput}
        accept=".json,.sqlite"
        type="file"
        hidden
        onChange={(ev) => {
          setFile(ev.target.files?.item(0) ?? null);
          setResult(null);
          setError(null);
        }}
      />
      <Button
        startIcon={<UploadFile />}
        onClick={() => fileInput.current?.click()}>
        Select collector file (JSON or SQLite)
      </Button>
      {file && (
        <Text element="div" size="normal">
          {file.name}
        </Text>
      )}
      {file && (
        <div className={s.importButton}>
          {!loading && (
            <Button variant="contained" onClick={() => onImport()}>
              Import
            </Button>
          )}
          {loading && <CircularProgress size={16} />}
        </div>
      )}
      {error && (
        <Text className={s.alert} size="normal">
          {error}
        </Text>
      )}
      {result && (
        <Text className={s.noalert} size="normal">
          Added {num(result.tracks)} songs, {num(result.albums)} albums and{" "}
          {num(result.artists)} artists. {num(result.alreadyStored)} were
          already stored
          {result.incomplete > 0 &&
            `, ${num(result.incomplete)} were skipped for missing album or artist`}
          {result.isrcDropped > 0 &&
            `, ${num(result.isrcDropped)} kept no ISRC (another song has it)`}
          {result.skippedRows !== undefined &&
            result.skippedRows > 0 &&
            `, ${num(result.skippedRows)} rows did not match the collector format`}
          .
        </Text>
      )}
    </div>
  );
}
