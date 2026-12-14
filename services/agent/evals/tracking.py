"""Logs an evaluation to MLflow when MLFLOW_TRACKING_URI is set: one run per eval, with a trace of each Claude call."""

import os
from collections.abc import Callable, Iterator
from types import SimpleNamespace
from typing import Any

from app.telemetry import current_step, prompt_version

EXPERIMENT = "job-scout-evals"


def tracking_on() -> bool:
    return bool(os.environ.get("MLFLOW_TRACKING_URI"))


def load_mlflow() -> Any:
    """MLflow from the optional `mlflow` dependency group, with its usage reporting turned off."""
    os.environ.setdefault("MLFLOW_DISABLE_TELEMETRY", "true")
    import mlflow  # pyright: ignore[reportMissingImports]

    return mlflow


def traced(client: Any) -> Any:
    """Starts the eval's run and returns the client with its calls traced to it; the same client when tracking is off."""
    if not tracking_on():
        return client
    mlflow = load_mlflow()
    mlflow.set_experiment(EXPERIMENT)
    return TracedClient(client, mlflow, mlflow.start_run().info.run_id)


def log_result(
    eval_name: str, metrics: dict[str, Any], cost: float | None, model: str | None, version: str | None
) -> None:
    """Names the open run after the eval, logs its parameters and numeric metrics, and ends it."""
    if not tracking_on():
        return
    mlflow = load_mlflow()
    if mlflow.active_run() is None:
        return
    mlflow.set_tag("mlflow.runName", eval_name)
    mlflow.log_params({key: value for key, value in (("model", model), ("prompt_version", version)) if value})
    mlflow.log_metrics(dict(numeric({**metrics, "cost": cost})))
    mlflow.end_run()


def numeric(metrics: dict[str, Any], prefix: str = "") -> Iterator[tuple[str, float]]:
    """The numbers in nested metrics, each named by its path, such as steadied/mean_spread."""
    for key, value in metrics.items():
        if isinstance(value, dict):
            yield from numeric(value, f"{prefix}{key}/")
        elif isinstance(value, int | float) and not isinstance(value, bool):
            yield f"{prefix}{key}", float(value)


class TracedClient:
    """An Anthropic client whose messages.create and beta.messages.parse calls are traced to an MLflow run."""

    def __init__(self, client: Any, mlflow: Any, run_id: str):
        self._client = client
        self._mlflow = mlflow
        self._run_id = run_id

    @property
    def models(self) -> Any:
        return self._client.models

    @property
    def messages(self) -> SimpleNamespace:
        return SimpleNamespace(create=self._traced(self._client.messages.create))

    @property
    def beta(self) -> SimpleNamespace:
        return SimpleNamespace(messages=SimpleNamespace(parse=self._traced(self._client.beta.messages.parse)))

    def _traced(self, method: Callable[..., Any]) -> Callable[..., Any]:
        def call(**kwargs: Any) -> Any:
            with self._mlflow.start_span(current_step.get(), span_type="CHAT_MODEL", run_id=self._run_id) as span:
                output_format = kwargs.get("output_format")
                span.set_inputs({**kwargs, "output_format": getattr(output_format, "__name__", None)})
                span.set_attributes(
                    {
                        "mlflow.llm.model": str(kwargs.get("model", "")),
                        "prompt_version": prompt_version(kwargs.get("system"), output_format),
                    }
                )
                response = method(**kwargs)
                span.set_outputs(response.model_dump(mode="json"))
                span.set_attribute("mlflow.chat.tokenUsage", token_usage(response.usage))
                return response

        return call


def token_usage(usage: Any) -> dict[str, int]:
    """A response's token counts under the names MLflow shows; input covers cached tokens too."""
    read = usage.cache_read_input_tokens or 0
    written = usage.cache_creation_input_tokens or 0
    total_input = usage.input_tokens + read + written
    return {
        "input_tokens": total_input,
        "output_tokens": usage.output_tokens,
        "total_tokens": total_input + usage.output_tokens,
        "cache_read_input_tokens": read,
        "cache_creation_input_tokens": written,
    }
