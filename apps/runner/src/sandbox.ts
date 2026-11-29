// Runs one program in a fresh, locked-down container and always removes it afterwards.
import { RUN_LIMITS, type Language, type RunResult } from "@codesync/shared";
import type Docker from "dockerode";
import { performance } from "node:perf_hooks";
import { Writable } from "node:stream";
import { CappedBuffer } from "./capped-buffer";
import { isolationProblems, PROBE_CODE, type IsolationReport } from "./isolation";
import { buildContainerSpec, IMAGES, type Limits } from "./spec";

export interface SandboxRunner {
  readonly ready: boolean;
  run(language: Language, code: string, stdin: string): Promise<RunResult>;
}

/** Every sandbox container carries this label (see buildContainerSpec). */
const SANDBOX_LABEL = "codesync.sandbox=1";

export class DockerSandbox implements SandboxRunner {
  private verified = false;
  /** Containers of runs in progress, which cleanup() leaves alone. */
  private readonly active = new Set<string>();

  constructor(
    private readonly docker: Docker,
    private readonly limits: Limits = RUN_LIMITS,
  ) {}

  get ready(): boolean {
    return this.verified;
  }

  /**
   * Gets ready to run code: waits for the Docker daemon, pulls the language images, then proves
   * from inside a container that the limits are enforced. Throws (so `ready` stays false) if not.
   */
  async prepare(log: (msg: string) => void = console.log): Promise<void> {
    await this.waitForDocker();
    const leftover = await this.cleanup();
    if (leftover > 0) log(`removed ${leftover} sandbox container(s) left by an earlier run`);
    for (const image of new Set(Object.values(IMAGES))) {
      try {
        await this.docker.getImage(image).inspect();
        log(`image ${image} present`);
      } catch {
        log(`pulling ${image}…`);
        const stream = await this.docker.pull(image);
        await new Promise<void>((resolve, reject) =>
          this.docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve())),
        );
        log(`pulled ${image}`);
      }
    }
    await this.verifyIsolation();
    log("sandbox limits verified");
    this.verified = true;
  }

  /**
   * Removes sandbox containers that are not part of a run in progress. If the runner crashed
   * mid-run, its container would otherwise keep going (a runaway program never stops on its own).
   * Returns how many were removed.
   */
  async cleanup(): Promise<number> {
    const containers = await this.docker.listContainers({
      all: true,
      filters: { label: [SANDBOX_LABEL] },
    });
    const stale = containers.filter((c) => !this.active.has(c.Id));
    await Promise.all(
      stale.map((c) =>
        this.docker
          .getContainer(c.Id)
          .remove({ force: true })
          .catch(() => undefined),
      ),
    );
    return stale.length;
  }

  /** The daemon may still be starting when it shares a VM with the runner. */
  private async waitForDocker(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.docker.ping();
        return;
      } catch (err) {
        if (Date.now() > deadline) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  private async verifyIsolation(): Promise<void> {
    const result = await this.run("python", PROBE_CODE, "");
    let report: IsolationReport;
    try {
      report = JSON.parse(result.stdout) as IsolationReport;
    } catch {
      throw new Error(
        `sandbox probe produced no report (exit ${result.exit_code}): ${result.stderr}`,
      );
    }
    const problems = isolationProblems(report, this.limits);
    if (problems.length > 0) {
      throw new Error(`sandbox is not isolated on this host: ${problems.join("; ")}`);
    }
  }

  async run(language: Language, code: string, stdin: string): Promise<RunResult> {
    const container = await this.docker.createContainer(
      buildContainerSpec(language, code, stdin, this.limits),
    );
    this.active.add(container.id);
    const stdout = new CappedBuffer(this.limits.outputBytes);
    const stderr = new CappedBuffer(this.limits.outputBytes);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let flooded: () => void = () => undefined;
    const floodSignal = new Promise<"flood">((resolve) => {
      flooded = () => resolve("flood");
    });

    try {
      // Attach before starting so no output is missed. Non-TTY streams are multiplexed.
      const stream = await container.attach({ stream: true, stdout: true, stderr: true });
      const streamDone = new Promise<void>((resolve) => {
        stream.once("end", resolve);
        stream.once("close", resolve);
        stream.once("error", () => resolve());
      });
      const sink = (buffer: CappedBuffer) =>
        new Writable({
          write(chunk: Buffer, _encoding, callback) {
            if (!buffer.push(chunk)) flooded();
            callback();
          },
        });
      this.docker.modem.demuxStream(stream, sink(stdout), sink(stderr));

      await container.start();
      const startedAt = performance.now();
      const exited = container.wait() as Promise<{ StatusCode: number }>;
      const deadline = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), this.limits.timeoutMs);
      });

      const outcome = await Promise.race([exited, deadline, floodSignal]);
      if (outcome === "timeout" || outcome === "flood") {
        await container.kill().catch(() => undefined);
      }
      const { StatusCode } = typeof outcome === "object" ? outcome : await exited;
      const durationMs = Math.round(performance.now() - startedAt);

      // Let buffered output drain (bounded, in case the stream never closes).
      await Promise.race([streamDone, new Promise((resolve) => setTimeout(resolve, 500))]);
      const state = await container
        .inspect()
        .then((info) => info.State)
        .catch(() => undefined);

      return {
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        exit_code: StatusCode,
        duration_ms: durationMs,
        timed_out: outcome === "timeout",
        oom_killed: Boolean(state?.OOMKilled),
        output_truncated: stdout.truncated || stderr.truncated,
      };
    } finally {
      clearTimeout(timer);
      await container.remove({ force: true }).catch(() => undefined);
      this.active.delete(container.id);
    }
  }
}
