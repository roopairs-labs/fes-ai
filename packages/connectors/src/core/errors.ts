export class ConnectorBlockedError extends Error {
  readonly connectorId: string;
  constructor(connectorId: string, reason: string) {
    super(`Connector "${connectorId}" is blocked by the source's terms or robots.txt: ${reason}`);
    this.name = "ConnectorBlockedError";
    this.connectorId = connectorId;
  }
}

/** Never echo a key or token from a URL into a message or log. */
export function redactUrl(url: string): string {
  return url.replace(/([?&][^=&]*(?:key|token|secret|signature)[^=&]*=)[^&]*/gi, "$1REDACTED");
}

export class RobotsDisallowedError extends Error {
  readonly url: string;
  constructor(url: string) {
    super(`robots.txt disallows ${redactUrl(url)} for the FES AI user agent`);
    this.name = "RobotsDisallowedError";
    this.url = redactUrl(url);
  }
}

export class SourceHttpError extends Error {
  readonly url: string;
  readonly status: number;
  constructor(url: string, status: number) {
    super(`${redactUrl(url)} answered HTTP ${status}`);
    this.name = "SourceHttpError";
    this.url = redactUrl(url);
    this.status = status;
  }
}

export class SourceFormatError extends Error {
  readonly source: string;
  constructor(source: string, detail: string) {
    super(`${source} returned data in an unexpected shape: ${detail}`);
    this.name = "SourceFormatError";
    this.source = source;
  }
}

export class SourceNetworkError extends Error {
  readonly url: string;
  constructor(url: string, reason: string) {
    super(`Could not reach ${redactUrl(url)}: ${reason}`);
    this.name = "SourceNetworkError";
    this.url = redactUrl(url);
  }
}
