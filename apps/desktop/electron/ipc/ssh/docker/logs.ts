import type { ClientChannel } from 'ssh2';
import { v4 as uuidv4 } from 'uuid';
import { dockerLogCommand } from '../../../docker/log-command';
import { safeHandle } from '../../safe-ipc';
import { sshSessionSchema } from '../../schemas/ssh';
import { dockerLogsStreamStartSchema, dockerLogsStreamStopSchema } from '../../schemas/docker';
import { releaseDockerBackgroundSession, SSHDockerContext } from './context';

export function setupDockerLogHandlers(ctx: SSHDockerContext) {
  const { activeSessions, execCommand, requireClient } = ctx;

  const streams = new Map<string, () => void>();

  safeHandle(
    'ssh:docker:logs-stream-start',
    dockerLogsStreamStartSchema,
    async (event, params) => {
      const session = activeSessions.get(params.sessionId);
      if (!session) return { success: false, error: 'SSH session not found' };

      const streamId = uuidv4();
      const owner: { backgroundSessionId?: string } = {};
      const sender = event.sender;
      let channel: ClientChannel | undefined;
      let closed = false;

      function stop() {
        if (closed) return;
        closed = true;
        streams.delete(streamId);
        sender.removeListener('destroyed', stop);
        sender.removeListener('render-process-gone', stop);
        sender.removeListener('did-navigate', stop);
        try {
          // Send stdin EOF even when Docker hasn't written a single line.
          channel?.end();
          channel?.close();
        } finally {
          releaseDockerBackgroundSession(owner);
        }
      }

      function ended() {
        if (closed) return;
        stop();
        if (!sender.isDestroyed()) sender.send('ssh:docker:logs-stream-end', { streamId });
      }

      sender.once('destroyed', stop);
      sender.once('render-process-gone', stop);
      sender.once('did-navigate', stop);
      try {
        let effectiveSession = session;
        if (session.isWorkerSession) {
          owner.backgroundSessionId = await ctx.createBackgroundSSHSession(session.hostId);
          const background = activeSessions.get(owner.backgroundSessionId);
          if (!background?.client || closed) {
            throw new Error('Docker log session unavailable');
          }
          effectiveSession = background;
        }

        // A dedicated exec channel has no interactive shell, echo or prompt.
        const client = requireClient(effectiveSession).getClient();
        const command = dockerLogCommand(params.containerId, params.tail ?? 100, true);
        channel = await new Promise<ClientChannel>((resolve, reject) => {
          client.exec(command, (error, stream) => {
            if (error) return reject(error);
            stream.on('error', ended);
            stream.on('close', ended);
            resolve(stream);
          });
        });
        if (closed) {
          channel.end();
          channel.close();
          throw new Error('Docker log session closed');
        }

        streams.set(streamId, stop);
        channel.setEncoding('utf8');
        channel.on('data', (data: string) => {
          if (!closed && !sender.isDestroyed()) {
            sender.send('ssh:docker:logs-stream-data', { streamId, data });
          }
        });
        return { success: true, streamId };
      } catch (error) {
        // The owner can disappear while its background session is being created.
        if (closed) releaseDockerBackgroundSession(owner);
        else stop();
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  safeHandle(
    'ssh:docker:logs-stream-stop',
    dockerLogsStreamStopSchema,
    (_event, params) => {
      streams.get(params.streamId)?.();
      return { success: true };
    }
  );

  /**
   * Get host memory info for memory limit display
   */
  safeHandle(
    'ssh:docker:host-memory',
    sshSessionSchema,
    async (_event, params) => {
      try {
        const session = activeSessions.get(params.sessionId);
        if (!session) {
          throw new Error('SSH session not found');
        }
  
        // Get total memory from /proc/meminfo
        const result = await execCommand(session, "grep MemTotal /proc/meminfo | awk '{print $2}'");
  
        if (result.exitCode !== 0) {
          return { success: false, error: 'Failed to get host memory' };
        }
  
        const memKb = parseInt(result.stdout.trim(), 10);
        const memBytes = memKb * 1024;
  
        return {
          success: true,
          totalMemory: memBytes,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return { success: false, error: errorMessage };
      }
    }
  );
  
  
  
}
