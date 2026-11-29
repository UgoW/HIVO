import type { ErrorRequestHandler, RequestHandler } from "express";
import { STATUS_CODES } from "node:http";
import type { Logger } from "pino";
import { ZodError } from "zod";

/** Corps d'erreur au format RFC 9457 (Problem Details). */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  errors?: { path: string; message: string }[];
}

/** Erreur métier ou HTTP qui sera renvoyée telle quelle au client. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    detail?: string,
    readonly type = "about:blank",
  ) {
    super(detail ?? title);
  }
}

export const notFound: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, "Not Found", `Aucune route pour ${req.method} ${req.path}`));
};

function send(res: Parameters<ErrorRequestHandler>[2], problem: ProblemDetails): void {
  res.status(problem.status).type("application/problem+json").json(problem);
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const instance = req.originalUrl;

    if (err instanceof ZodError) {
      return send(res, {
        type: "about:blank",
        title: "Bad Request",
        status: 400,
        detail: "La requête ne respecte pas le format attendu.",
        instance,
        errors: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    if (err instanceof HttpError) {
      return send(res, { type: err.type, title: err.title, status: err.status, detail: err.message, instance });
    }

    // Erreurs levées par les middlewares Express (JSON mal formé, corps trop gros…) : elles portent un statut 4xx.
    const status = typeof err?.status === "number" ? err.status : typeof err?.statusCode === "number" ? err.statusCode : 500;
    if (status >= 400 && status < 500) {
      return send(res, { type: "about:blank", title: STATUS_CODES[status] ?? "Bad Request", status, detail: err.message, instance });
    }

    logger.error({ err, path: instance }, "erreur non gérée");
    return send(res, {
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      detail: "Une erreur interne est survenue.",
      instance,
    });
  };
}
