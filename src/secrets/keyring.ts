import { spawn } from "node:child_process";

export interface SecretStore {
  available(): Promise<boolean>;
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  private value: string | null = null;
  constructor(private readonly ready = true) {}
  async available() {
    return this.ready;
  }
  async get() {
    return this.value;
  }
  async set(value: string) {
    if (!this.ready) throw new Error("Keyring is unavailable");
    this.value = value;
  }
  async clear() {
    this.value = null;
  }
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Runner = (command: string, args: string[], input?: string) => Promise<CommandResult>;

export function spawnRunner(): Runner {
  return (command, args, input) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") resolve({ code: 127, stdout: "", stderr: error.message });
        else reject(error);
      });
      child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      if (input != null) child.stdin.end(input);
      else child.stdin.end();
    });
}

const SERVICE = "reliquary";
const ACCOUNT = "trade-session";

const LINUX_SECRET_TOOL = "/usr/bin/secret-tool";

export class CommandSecretStore implements SecretStore {
  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly run: Runner = spawnRunner(),
  ) {}

  private linuxTool(): string {
    return LINUX_SECRET_TOOL;
  }

  async available(): Promise<boolean> {
    if (this.platform === "linux") {
      const result = await this.run(this.linuxTool(), ["--version"]);
      return result.code === 0;
    }
    if (this.platform === "darwin") {
      const result = await this.run("security", ["help"]);
      return result.code === 0;
    }
    return false;
  }

  async get(): Promise<string | null> {
    if (this.platform === "linux") {
      const result = await this.run(this.linuxTool(), ["lookup", "service", SERVICE, "account", ACCOUNT]);
      if (result.code !== 0) return null;
      return result.stdout.trim() || null;
    }
    if (this.platform === "darwin") {
      const result = await this.run("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);
      if (result.code !== 0) return null;
      return result.stdout.trim() || null;
    }
    return null;
  }

  async set(value: string): Promise<void> {
    if (this.platform === "linux") {
      const result = await this.run(
        this.linuxTool(),
        ["store", "--label=Reliquary trade session", "service", SERVICE, "account", ACCOUNT],
        value,
      );
      if (result.code !== 0) throw new Error("Could not store the trade session in the system keyring");
      return;
    }
    if (this.platform === "darwin") {
      const result = await this.run("security", [
        "add-generic-password",
        "-U",
        "-s",
        SERVICE,
        "-a",
        ACCOUNT,
        "-w",
        value,
      ]);
      if (result.code !== 0) throw new Error("Could not store the trade session in the Keychain");
      return;
    }
    throw new Error("This operating system has no supported keyring");
  }

  async clear(): Promise<void> {
    if (this.platform === "linux") {
      await this.run(this.linuxTool(), ["clear", "service", SERVICE, "account", ACCOUNT]);
      return;
    }
    if (this.platform === "darwin") {
      await this.run("security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT]);
    }
  }
}

export function systemSecretStore(): SecretStore {
  return new CommandSecretStore();
}
