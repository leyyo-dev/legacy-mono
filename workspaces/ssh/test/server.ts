// An in-process SSH server for the tests without Docker: password and public key logins, `exec`
// through the local `sh`, and the `sftp` subsystem over a temporary folder (its `/`). The SFTP
// driver's tests use it too.
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import type { AddressInfo, Socket } from 'node:net';
import * as path from 'node:path';
import { testKit } from '@leyyo/test';
import {
  Server,
  utils,
  type AuthContext,
  type Connection,
  type FileEntry,
  type ParsedKey,
  type SFTPWrapper,
} from 'ssh2';

const { STATUS_CODE } = utils.sftp;

/**
 * A `signal` request of a client in ssh2's protocol trace (a prefix per connection comes first);
 * the group is the signal's name.
 */
const SIGNAL_REQUEST = / Inbound: CHANNEL_REQUEST \(r:\d+, signal: (\w+)\)$/;

/** The user and the password the server takes. */
export const FAKE_USER = 'leyyo';
export const FAKE_PASSWORD = 'secret';

/** A command whose channel the server closes after some output, without an exit status. */
export const NO_STATUS = 'leyyo-no-status';

/** A running fake server. */
export interface FakeSshServer {
  readonly port: number;
  /** The folder that is `/` of its SFTP and the folder its commands run in. */
  readonly folder: string;
  /** The SHA-256 fingerprint of its host key, as `ssh-keygen -l` prints it. */
  readonly fingerprint: string;
  /** The private key of a user the server takes, its text. */
  readonly userKey: string;
  /** How many logins it accepted. */
  readonly logins: number;
  /** How many client connections are open now. */
  readonly connections: number;
  /** The names of the signals its clients asked for their commands (`KILL`), oldest first. */
  readonly signals: readonly string[];
  /** What its clients answered to the password prompt of keyboard-interactive. */
  readonly answers: readonly string[];
  /** Closes every connection of its clients, as a dropped network would. */
  drop(): void;
  /**
   * Stops reading from the connections open now, as a peer that died without closing them would:
   * the sockets stay open and nothing is answered. `stop` destroys them.
   */
  freeze(): void;
  /** Stops the server and removes its folder. */
  stop(): Promise<void>;
}

/**
 * Starts a fake server on a free port of localhost; with `isStatusless` it closes the channel of every
 * command without an exit status, as some network devices do.
 */
export async function startFakeSshServer(isStatusless = false): Promise<FakeSshServer> {
  const temp = testKit.tempFolder();
  const folder = temp.path;
  const hostKey = keyPair();
  const userKey = keyPair();
  const userPublic = parse(userKey.public);
  const hostPublic = parse(hostKey.public).getPublicSSH();
  const fingerprint = `SHA256:${createHash('sha256').update(hostPublic).digest('base64').replace(/=+$/, '')}`;
  const clients = new Set<Connection>();
  const frozen = new Set<Socket>();
  let logins = 0;
  const signals: string[] = [];
  const answers: string[] = [];
  // ssh2's server hands a `signal` request to no listener once the command runs (its channel is
  // no session any more), so the requests are read from its protocol trace. The command is not
  // signalled here; a closed channel kills it below.
  const debug = (message: string): void => {
    const signal = SIGNAL_REQUEST.exec(message)?.[1];
    if (signal !== undefined) {
      signals.push(signal);
    }
  };
  const server = new Server({ hostKeys: [hostKey.private], debug }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => undefined);
    client.on('authentication', (ctx) => {
      if (ctx.method === 'keyboard-interactive') {
        ctx.prompt([{ prompt: 'Password: ', echo: false }], (given) => {
          answers.push(...given);
          if (given[0] === FAKE_PASSWORD) {
            logins++;
            ctx.accept();
          } else {
            ctx.reject();
          }
        });
      } else if (isAccepted(ctx, userPublic)) {
        logins++;
        ctx.accept();
      } else {
        ctx.reject(['password', 'publickey', 'keyboard-interactive']);
      }
    });
    client.on('ready', () => {
      client.on('session', (acceptSession) => {
        const session = acceptSession();
        session.on('exec', (accept, _reject, info) => {
          const channel = accept();
          if (isStatusless || info.command.includes(NO_STATUS)) {
            channel.write('part');
            channel.close();
            return;
          }
          const child = spawn('sh', ['-c', info.command], { cwd: folder });
          channel.pipe(child.stdin);
          child.stdin.on('error', () => undefined);
          child.stdout.pipe(channel, { end: false });
          child.stderr.pipe(channel.stderr, { end: false });
          channel.on('close', () => child.kill('SIGKILL'));
          child.on('close', (code, signal) => {
            if (code === null) {
              channel.exit(signal?.replace(/^SIG/, '') ?? 'KILL', false, '');
            } else {
              channel.exit(code);
            }
            channel.end();
          });
        });
        session.on('sftp', (accept) => {
          serveSftp(accept(), folder);
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    folder,
    fingerprint,
    userKey: userKey.private,
    get logins() {
      return logins;
    },
    get connections() {
      return clients.size;
    },
    get signals() {
      return signals;
    },
    get answers() {
      return answers;
    },
    drop() {
      for (const client of clients) {
        client.end();
      }
    },
    freeze() {
      for (const client of clients) {
        // ssh2 keeps the socket of a connection in `_sock`; a test reaches it to stop reading.
        const socket = (client as unknown as { _sock: Socket })._sock;
        socket.pause();
        frozen.add(socket);
      }
    },
    async stop() {
      for (const socket of frozen) {
        socket.destroy();
      }
      for (const client of clients) {
        client.end();
      }
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
      temp.remove();
    },
  };
}

/**
 * A new ed25519 key pair that ssh2 can read back. Now and then ssh2 writes a key its own parser
 * refuses ("Malformed OpenSSH public key"), so a pair is made again until both halves parse.
 */
function keyPair(): { private: string; public: string } {
  for (let attempt = 1; ; attempt++) {
    const pair = utils.generateKeyPairSync('ed25519');
    const refused = [pair.public, pair.private]
      .map((k) => utils.parseKey(k))
      .find((k): k is Error => k instanceof Error);
    if (refused === undefined) {
      return pair;
    }
    if (attempt === 20) {
      throw refused;
    }
  }
}

function parse(key: string): ParsedKey {
  const parsed = utils.parseKey(key);
  if (parsed instanceof Error) {
    throw parsed;
  }
  return parsed;
}

function isAccepted(ctx: AuthContext, userPublic: ParsedKey): boolean {
  if (ctx.username !== FAKE_USER) {
    return false;
  }
  if (ctx.method === 'password') {
    return ctx.password === FAKE_PASSWORD;
  }
  if (ctx.method !== 'publickey') {
    return false;
  }
  const expected = userPublic.getPublicSSH();
  if (ctx.key.data.length !== expected.length || !timingSafeEqual(ctx.key.data, expected)) {
    return false;
  }
  // Without a signature the client only asks whether the key would do.
  return (
    ctx.signature === undefined ||
    ctx.blob === undefined ||
    userPublic.verify(ctx.blob, ctx.signature, ctx.hashAlgo)
  );
}

/** One open handle of the SFTP server: a file or a folder. */
type Handle = { readonly fd: number } | { readonly dir: string; isDone: boolean };

/** Serves SFTP over `folder` as `/`, as OpenSSH does: a rename never overwrites. */
function serveSftp(sftp: SFTPWrapper, folder: string): void {
  const handles = new Map<number, Handle>();
  let next = 0;
  const local = (remote: string): string => path.join(folder, path.posix.resolve('/', remote));
  const handleOf = (buffer: Buffer): Handle | undefined => handles.get(buffer.readUInt32BE(0));
  const newHandle = (handle: Handle): Buffer => {
    const id = next++;
    handles.set(id, handle);
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(id, 0);
    return buffer;
  };
  const fail = (id: number, e: unknown): void => {
    const code = (e as NodeJS.ErrnoException).code;
    sftp.status(
      id,
      code === 'ENOENT'
        ? STATUS_CODE.NO_SUCH_FILE
        : code === 'EACCES' || code === 'EPERM'
          ? STATUS_CODE.PERMISSION_DENIED
          : STATUS_CODE.FAILURE,
    );
  };
  const attrsOf = (stats: fs.Stats): FileEntry['attrs'] => ({
    mode: stats.mode,
    uid: stats.uid,
    gid: stats.gid,
    size: stats.size,
    atime: Math.floor(stats.atimeMs / 1000),
    mtime: Math.floor(stats.mtimeMs / 1000),
  });
  const attempt = (id: number, work: () => void): void => {
    try {
      work();
    } catch (e) {
      fail(id, e);
    }
  };

  sftp.on('OPEN', (id, filename, flags) => {
    attempt(id, () => {
      const mode = utils.sftp.flagsToString(flags) ?? 'r';
      sftp.handle(id, newHandle({ fd: fs.openSync(local(filename), mode) }));
    });
  });
  sftp.on('READ', (id, handle, offset, length) => {
    const open = handleOf(handle);
    if (open === undefined || !('fd' in open)) {
      sftp.status(id, STATUS_CODE.FAILURE);
      return;
    }
    attempt(id, () => {
      const buffer = Buffer.alloc(length);
      const read = fs.readSync(open.fd, buffer, 0, length, offset);
      if (read === 0) {
        sftp.status(id, STATUS_CODE.EOF);
      } else {
        sftp.data(id, buffer.subarray(0, read));
      }
    });
  });
  sftp.on('WRITE', (id, handle, offset, data) => {
    const open = handleOf(handle);
    if (open === undefined || !('fd' in open)) {
      sftp.status(id, STATUS_CODE.FAILURE);
      return;
    }
    attempt(id, () => {
      fs.writeSync(open.fd, data, 0, data.length, offset);
      sftp.status(id, STATUS_CODE.OK);
    });
  });
  sftp.on('FSTAT', (id, handle) => {
    const open = handleOf(handle);
    if (open === undefined || !('fd' in open)) {
      sftp.status(id, STATUS_CODE.FAILURE);
      return;
    }
    attempt(id, () => {
      sftp.attrs(id, attrsOf(fs.fstatSync(open.fd)));
    });
  });
  sftp.on('CLOSE', (id, handle) => {
    const open = handleOf(handle);
    handles.delete(handle.readUInt32BE(0));
    attempt(id, () => {
      if (open !== undefined && 'fd' in open) {
        fs.closeSync(open.fd);
      }
      sftp.status(id, STATUS_CODE.OK);
    });
  });
  sftp.on('OPENDIR', (id, dir) => {
    attempt(id, () => {
      if (!fs.statSync(local(dir)).isDirectory()) {
        sftp.status(id, STATUS_CODE.FAILURE);
        return;
      }
      sftp.handle(id, newHandle({ dir: local(dir), isDone: false }));
    });
  });
  sftp.on('READDIR', (id, handle) => {
    const open = handleOf(handle);
    if (open === undefined || !('dir' in open)) {
      sftp.status(id, STATUS_CODE.FAILURE);
      return;
    }
    if (open.isDone) {
      sftp.status(id, STATUS_CODE.EOF);
      return;
    }
    open.isDone = true;
    attempt(id, () => {
      const names = fs.readdirSync(open.dir).map((name) => ({
        filename: name,
        longname: name,
        attrs: attrsOf(fs.lstatSync(path.join(open.dir, name))),
      }));
      sftp.name(id, [
        { filename: '.', longname: '.', attrs: attrsOf(fs.lstatSync(open.dir)) },
        ...names,
      ]);
    });
  });
  sftp.on('LSTAT', (id, file) => {
    attempt(id, () => {
      sftp.attrs(id, attrsOf(fs.lstatSync(local(file))));
    });
  });
  sftp.on('STAT', (id, file) => {
    attempt(id, () => {
      sftp.attrs(id, attrsOf(fs.statSync(local(file))));
    });
  });
  sftp.on('SETSTAT', (id) => {
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on('FSETSTAT', (id) => {
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on('REALPATH', (id, file) => {
    const resolved = path.posix.resolve('/', file);
    sftp.name(id, [{ filename: resolved, longname: resolved, attrs: {} as FileEntry['attrs'] }]);
  });
  sftp.on('MKDIR', (id, dir) => {
    attempt(id, () => {
      fs.mkdirSync(local(dir));
      sftp.status(id, STATUS_CODE.OK);
    });
  });
  sftp.on('RMDIR', (id, dir) => {
    attempt(id, () => {
      fs.rmdirSync(local(dir));
      sftp.status(id, STATUS_CODE.OK);
    });
  });
  sftp.on('REMOVE', (id, file) => {
    attempt(id, () => {
      fs.unlinkSync(local(file));
      sftp.status(id, STATUS_CODE.OK);
    });
  });
  sftp.on('RENAME', (id, from, to) => {
    attempt(id, () => {
      if (fs.existsSync(local(to))) {
        sftp.status(id, STATUS_CODE.FAILURE);
        return;
      }
      fs.renameSync(local(from), local(to));
      sftp.status(id, STATUS_CODE.OK);
    });
  });
}
