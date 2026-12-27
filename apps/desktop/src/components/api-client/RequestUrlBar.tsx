/**
 * Request URL Bar (v1.18.0)
 *
 * Main input bar for API requests:
 * - Method selector (dropdown)
 * - URL input field
 * - "Via Network" dropdown (direct or SSH tunnel)
 * - Send button
 */

import React, { useState } from 'react';
import { Send, ChevronDown, Wifi, Server, Square } from 'lucide-react';
import { Button, cn } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';
import type { ApiRequestKind, HttpMethod, HostsTable } from '@ownshell/core';
import { looksLikeCurl } from './curl-import';
import { SHORTCUT_LABELS } from './shortcuts';
import { VariableInput } from './variables/VariableInput';

// ============================================
// Method Colors
// ============================================

const methodColors: Record<HttpMethod, string> = {
  GET: 'text-blue-500',
  POST: 'text-amber-500',
  PUT: 'text-orange-500',
  PATCH: 'text-purple-500',
  DELETE: 'text-red-500',
  HEAD: 'text-muted-foreground',
  OPTIONS: 'text-muted-foreground',
};

const methodBgColors: Record<HttpMethod, string> = {
  GET: 'bg-blue-500',
  POST: 'bg-amber-500',
  PUT: 'bg-orange-500',
  PATCH: 'bg-purple-500',
  DELETE: 'bg-red-500',
  HEAD: 'bg-muted',
  OPTIONS: 'bg-muted',
};

const methods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

// ============================================
// Props
// ============================================

interface RequestUrlBarProps {
  environment: React.ReactNode;
  /** WebSocket: the button connects/disconnects instead of sending. */
  kind?: ApiRequestKind;
  onKindChange?: (kind: ApiRequestKind) => void;
  method: HttpMethod;
  /** GraphQL body: the request is always sent as POST, other methods cannot be picked. */
  methodLocked?: boolean;
  url: string;
  networkHostId: string | null;
  hosts: HostsTable[];
  isLoading?: boolean;
  onMethodChange: (method: HttpMethod) => void;
  onUrlChange: (url: string) => void;
  onNetworkHostChange: (hostId: string | null) => void;
  onSend: () => void;
  onCancel: () => void;
  /** A pasted `curl ...` command replaces the request instead of being inserted as URL. */
  onPasteCurl: (command: string) => void;
}

export const RequestUrlBar: React.FC<RequestUrlBarProps> = ({
  environment,
  kind = 'http',
  onKindChange,
  method,
  methodLocked = false,
  url,
  networkHostId,
  hosts,
  isLoading = false,
  onMethodChange,
  onUrlChange,
  onNetworkHostChange,
  onSend,
  onCancel,
  onPasteCurl,
}) => {
  const { t } = useTranslation();
  const webSocket = kind === 'websocket';
  const [showMethodDropdown, setShowMethodDropdown] = useState(false);
  const [showNetworkDropdown, setShowNetworkDropdown] = useState(false);

  // Get selected host name
  const selectedHost = hosts.find((h) => h.id === networkHostId);
  const networkLabel = selectedHost
    ? 'SSH · ' + selectedHost.label
    : networkHostId
      ? t('api.missingRoute')
      : t('api.direct');

  // Handle Enter key to send
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 p-2 bg-background border-b border-border">
      {/* Method Selector */}
      <div
        className="relative"
        onKeyDown={(e) => e.key === 'Escape' && setShowMethodDropdown(false)}
      >
        <button
          type="button"
          onClick={() => setShowMethodDropdown(!showMethodDropdown)}
          aria-expanded={showMethodDropdown}
          className={cn(
            'flex items-center gap-1.5 px-3 py-2 rounded-md border border-border bg-secondary font-bold text-sm transition-colors hover:bg-accent',
            webSocket ? 'text-teal-500' : methodColors[method]
          )}
        >
          {webSocket ? 'WS' : method}
          <ChevronDown className="w-4 h-4 text-muted-foreground" />
        </button>

        {showMethodDropdown && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowMethodDropdown(false)} />
            <div className="absolute left-0 top-full mt-1 bg-popover border border-border rounded-md shadow-lg py-1 z-50 min-w-[100px]">
              {methods.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={methodLocked && m !== 'POST'}
                  title={methodLocked && m !== 'POST' ? t('api.graphql.methodLocked') : undefined}
                  onClick={() => {
                    onMethodChange(m);
                    onKindChange?.('http');
                    setShowMethodDropdown(false);
                  }}
                  className={cn(
                    'w-full px-3 py-1.5 text-sm font-bold text-left hover:bg-primary/10 transition-colors disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
                    methodColors[m],
                    !webSocket && method === m && 'bg-primary/20'
                  )}
                >
                  {m}
                </button>
              ))}
              {onKindChange && (
                <>
                  <div className="my-1 border-t border-border" />
                  <button
                    type="button"
                    onClick={() => {
                      onKindChange('websocket');
                      setShowMethodDropdown(false);
                    }}
                    className={cn(
                      'w-full px-3 py-1.5 text-sm font-bold text-left text-teal-500 hover:bg-primary/10 transition-colors',
                      webSocket && 'bg-primary/20'
                    )}
                  >
                    {t('api.ws.kind')}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* URL Input */}
      <div className="min-w-[155px] flex-1 relative">
        <VariableInput
          type="text"
          value={url}
          onValueChange={onUrlChange}
          onKeyDown={handleKeyDown}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text');
            if (looksLikeCurl(text)) {
              event.preventDefault();
              onPasteCurl(text);
            }
          }}
          placeholder={webSocket ? t('api.ws.urlPlaceholder') : t('api.urlPlaceholder')}
          className="w-full px-3 py-2 bg-secondary border border-border rounded-md text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
        />
      </div>

      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {environment}
        {/* Via Network Selector */}
        <div
          className="relative"
          onKeyDown={(e) => e.key === 'Escape' && setShowNetworkDropdown(false)}
        >
          <button
            type="button"
            onClick={() => setShowNetworkDropdown(!showNetworkDropdown)}
            aria-expanded={showNetworkDropdown}
            className={cn(
              'flex items-center gap-2 px-3 py-2 rounded-md border border-border bg-secondary text-sm transition-colors hover:bg-accent',
              networkHostId ? 'text-primary' : 'text-muted-foreground'
            )}
          >
            {networkHostId ? <Server className="w-4 h-4" /> : <Wifi className="w-4 h-4" />}
            <span title={networkLabel} className="max-w-[110px] truncate">
              {networkLabel}
            </span>
            <ChevronDown className="w-4 h-4 text-muted-foreground" />
          </button>

          {showNetworkDropdown && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowNetworkDropdown(false)} />
              <div className="absolute right-0 top-full mt-1 bg-popover border border-border rounded-md shadow-lg py-1 z-50 min-w-[180px]">
                {/* Direct option */}
                <button
                  type="button"
                  onClick={() => {
                    onNetworkHostChange(null);
                    setShowNetworkDropdown(false);
                  }}
                  className={cn(
                    'w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left hover:bg-primary/10 transition-colors',
                    !networkHostId && 'bg-primary/20'
                  )}
                >
                  <Wifi className="w-4 h-4 text-muted-foreground" />
                  {t('api.direct', 'Direct')}
                </button>

                {/* Divider */}
                {hosts.length > 0 && <div className="my-1 border-t border-border" />}

                {/* SSH Hosts */}
                {hosts.map((host) => (
                  <button
                    key={host.id}
                    type="button"
                    onClick={() => {
                      onNetworkHostChange(host.id);
                      setShowNetworkDropdown(false);
                    }}
                    className={cn(
                      'w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left hover:bg-primary/10 transition-colors',
                      networkHostId === host.id && 'bg-primary/20'
                    )}
                  >
                    <Server className="w-4 h-4 text-primary" />
                    <span className="truncate">{host.label}</span>
                  </button>
                ))}

                {hosts.length === 0 && (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    {t('api.noHosts', 'No SSH hosts configured')}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Send / Cancel */}
        {isLoading ? (
          <Button
            variant="secondary"
            onClick={onCancel}
            className="px-4"
            title={`${t(webSocket ? 'api.ws.disconnect' : 'api.cancelRequest')} (${SHORTCUT_LABELS.cancel})`}
          >
            <Square className="w-4 h-4 mr-2" />
            {t(webSocket ? 'api.ws.disconnect' : 'api.cancelRequest')}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={onSend}
            disabled={!url.trim()}
            className={cn('px-4', webSocket ? 'bg-teal-600' : methodBgColors[method])}
            title={`${t(webSocket ? 'api.ws.connect' : 'api.send')} (${SHORTCUT_LABELS.send})`}
          >
            <Send className="w-4 h-4 mr-2" />
            {t(webSocket ? 'api.ws.connect' : 'api.send')}
          </Button>
        )}
      </div>
    </div>
  );
};
