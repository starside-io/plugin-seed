import { useEffect, useState, type FormEvent } from "react";

import { PageHeader } from "@/app/components/page-header";
import { Loading } from "@/app/components/states";
import { DesktopAppCard, UpdatesCard } from "@/app/components/updates";
import { host } from "@/client";
import { SectionCard, StatRow } from "@/ds/index";
import { invalidate } from "@/lib/use-rpc";
import type { Health, LogsStatus, ModuleConfig } from "@/types";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

/**
 * Settings, in a fixed order: the header sentence, the plugin's own
 * settings, updates, the desktop app, the files and the logs. Only the
 * second section belongs to the plugin. The rest is the host's and reads the
 * same in every plugin built from this one.
 *
 * The header names every case where the host reaches the network. When a
 * plugin adds one, it is named there and again at the control that starts it.
 */
export function Settings() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Everything here is local. Nothing in this app reaches the network by itself, apart from the update check below once you turn it on, the desktop app download when you ask for it, and the remote log sink once you turn it on."
      />
      <PluginSettings />
      <UpdatesCard />
      <DesktopAppCard />
      <Files />
      <Logs />
    </div>
  );
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The module config, read from GET /host/config and saved with POST
 * /host/config. One sample field. A plugin replaces the fields and keeps the
 * shape: load, edit a copy, send only what changed, show what the host said.
 */
function PluginSettings() {
  const [config, setConfig] = useState<ModuleConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [limit, setLimit] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void host
      .config()
      .then((answer) => {
        setConfig(answer);
        setLimit(String(answer.listLimit));
      })
      .catch((caught: unknown) => setLoadError(message(caught)));
  }, []);

  const changed = config !== null && limit.trim() !== "" && Number(limit) !== config.listLimit;

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const answer = await host.saveConfig({ listLimit: Number(limit) });
      setConfig(answer);
      setLimit(String(answer.listLimit));
      setSaved(true);
      // A config change can move what every open read returns.
      invalidate();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title="Notes" description="How the sample module behaves. Stored in the host's own file, on this machine.">
      {loadError ? (
        <p className="text-negative text-sm">The host did not return the config: {loadError}</p>
      ) : config === null ? (
        <Loading lines={1} />
      ) : (
        <form className="space-y-3" onSubmit={(event) => void save(event)}>
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="list-limit">Notes to list</Label>
            <Input
              id="list-limit"
              type="number"
              min={1}
              value={limit}
              onChange={(event) => {
                setLimit(event.target.value);
                setSaved(false);
              }}
            />
            <p className="text-muted-foreground text-xs">How many notes a list returns when it is asked for no number.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={!changed || saving}>
              {saving ? "Saving" : "Save"}
            </Button>
            {saved ? <span className="text-positive text-sm">Saved.</span> : null}
            {error ? <span className="text-negative text-sm">{error}</span> : null}
          </div>
        </form>
      )}
    </SectionCard>
  );
}

/** Where the data is, read from GET /health. */
function Files() {
  const [health, setHealth] = useState<Health | null>(null);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    void host
      .health()
      .then(setHealth)
      .catch(() => setHealth(null))
      .finally(() => setAsked(true));
  }, []);

  return (
    <SectionCard title="The files" description="Two of them: the silo holds the module's data, the host file holds settings, the audit log and what waits in review.">
      {health === null ? (
        asked ? (
          <p className="text-muted-foreground text-sm">The host is not answering.</p>
        ) : (
          <Loading lines={1} />
        )
      ) : (
        <div className="space-y-1">
          <StatRow label="Silo" value={<code className="text-xs font-normal break-all">{health.silo}</code>} />
          <StatRow label="Host" value={<code className="text-xs font-normal break-all">{health.hostDb}</code>} />
          <StatRow label="Tools" value={health.tools} />
        </div>
      )}
    </SectionCard>
  );
}

/**
 * The local log file, and the opt-in remote sink. The file is always written
 * and never leaves the machine. The sink is off until the owner turns it on
 * here, and what it sends is said beside the switch.
 */
function Logs() {
  const [logs, setLogs] = useState<LogsStatus | null>(null);
  const [asked, setAsked] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function take(answer: LogsStatus) {
    setLogs(answer);
    setEnabled(answer.remote.enabled);
    setEndpoint(answer.remote.endpoint);
  }

  useEffect(() => {
    void host
      .logs()
      .then(take)
      .catch(() => setLogs(null))
      .finally(() => setAsked(true));
  }, []);

  const changed = logs !== null && (enabled !== logs.remote.enabled || endpoint.trim() !== logs.remote.endpoint);
  const missingEndpoint = enabled && endpoint.trim() === "";

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      take(await host.saveLogs({ enabled, endpoint: endpoint.trim() }));
      setSaved(true);
    } catch (caught) {
      setError(message(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      title="Logs"
      description="The host writes a log to a file on this machine. That file is always on and never leaves it by itself."
    >
      {logs === null ? (
        asked ? (
          <p className="text-muted-foreground text-sm">The host did not say where the log is.</p>
        ) : (
          <Loading lines={1} />
        )
      ) : (
        <form className="space-y-4" onSubmit={(event) => void save(event)}>
          <StatRow label="Log file" value={<code className="text-xs font-normal break-all">{logs.file}</code>} />

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                id="remote-logs"
                type="checkbox"
                className="accent-primary size-4"
                checked={enabled}
                onChange={(event) => {
                  setEnabled(event.currentTarget.checked);
                  setSaved(false);
                }}
              />
              <Label htmlFor="remote-logs">Send error reports to a remote endpoint</Label>
            </div>
            <p className="text-muted-foreground pl-6 text-sm">
              Off until you turn it on. Once on, the host posts each log event to the endpoint below. An event carries
              error codes, tool names, versions and stack traces. It never carries content: nothing you typed and
              nothing a tool read or returned.
            </p>
            <div className="max-w-md space-y-1.5 pl-6">
              <Label htmlFor="remote-logs-endpoint">Endpoint</Label>
              <Input
                id="remote-logs-endpoint"
                type="url"
                value={endpoint}
                placeholder="https://logs.example.com/ingest"
                autoComplete="off"
                onChange={(event) => {
                  setEndpoint(event.target.value);
                  setSaved(false);
                }}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={!changed || missingEndpoint || saving}>
              {saving ? "Saving" : "Save"}
            </Button>
            {missingEndpoint ? (
              <span className="text-muted-foreground text-sm">Give an endpoint to turn this on.</span>
            ) : null}
            {saved ? <span className="text-positive text-sm">Saved.</span> : null}
            {error ? <span className="text-negative text-sm">{error}</span> : null}
          </div>
        </form>
      )}
    </SectionCard>
  );
}
