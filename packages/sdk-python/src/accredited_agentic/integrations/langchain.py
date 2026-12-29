"""A LangChain callback handler that reports chains, model calls and tool calls.

    import accredited_agentic as aa_sdk
    from accredited_agentic.integrations.langchain import callback_handler

    aa = aa_sdk.init()
    handler = callback_handler(aa)
    chain.invoke(question, config={"callbacks": [handler]})

``langchain_core`` is imported only inside :func:`callback_handler`, so this module can be imported without it.
"""

from __future__ import annotations

import importlib
import threading
import time
import uuid
from typing import Any, Callable, Dict, Optional, Tuple

from .._client import _elapsed_ms, _error_type, classify_error
from ._patch import count, read


class _Step:
    def __init__(self, kind: str, root: Optional[_Step], span_id: str, parent_span_id: Optional[str]) -> None:
        self.kind = kind
        # The top-level chain this step belongs to; None for the top-level chain itself and for a model or
        # tool call made outside any chain.
        self.root = root
        self.span_id = span_id
        self.parent_span_id = parent_span_id
        self.started = time.monotonic()
        self.run_id: Optional[str] = None
        self.fields: Dict[str, Any] = {}
        self.failure: Optional[Tuple[Any, str]] = None


def _name(serialized: Any, kwargs: Dict[str, Any]) -> Optional[str]:
    # The component's name: a class or tool name. Never its input.
    for found in (kwargs.get("name"), read(serialized, "name")):
        if isinstance(found, str) and found:
            return found
    path = read(serialized, "id")
    if isinstance(path, (list, tuple)) and path and isinstance(path[-1], str):
        return path[-1]
    return None


def _usage(response: Any) -> Dict[str, Any]:
    """Token counts of a finished model call, from where LangChain puts them."""
    generations = read(response, "generations")
    try:
        metadata = read(read(generations[0][0], "message"), "usage_metadata")
    except (IndexError, KeyError, TypeError):
        metadata = None
    if metadata is not None:
        return {
            "inputTokens": count(read(metadata, "input_tokens")),
            "outputTokens": count(read(metadata, "output_tokens")),
            "cachedInputTokens": count(read(read(metadata, "input_token_details"), "cache_read")),
        }
    usage = read(read(response, "llm_output"), "token_usage")
    return {
        "inputTokens": count(read(usage, "prompt_tokens")),
        "outputTokens": count(read(usage, "completion_tokens")),
    }


def callback_handler(aa: Any) -> Any:
    """Return a LangChain callback handler that reports to the client ``aa``.

    Pass it where LangChain takes callbacks: ``config={"callbacks": [handler]}``. One handler can serve any
    number of invocations, also concurrent ones.

    What is reported:

    - A top-level chain (a callback with no parent) is a run: ``run.started``, then ``run.completed`` or
      ``run.failed``, named after the chain. Chains inside it are not reported on their own; their model and
      tool calls belong to the run. A top-level chain started inside ``aa.run(...)`` carries that run as
      ``parentRunId`` when the callback runs in the caller's context.
    - A model call (``on_llm_start`` or ``on_chat_model_start`` to ``on_llm_end`` or ``on_llm_error``) is
      ``model.completed`` or ``model.failed``, with the model and provider LangChain names
      (``ls_model_name``, ``ls_provider``, or the ``model`` of the invocation parameters) and the token
      counts of the answer (``usage_metadata``, or ``llm_output["token_usage"]``) when it has them.
    - A tool call is ``action.completed`` or ``action.failed`` with ``tool`` set to the tool's name and
      ``action`` to ``"invoke"``.

    Never sent: prompts, messages, chain inputs and outputs, tool inputs and outputs, error messages.
    Not reported: retrievers, agent actions, streamed tokens. Run limits do not apply: a callback cannot
    stop a call. A failure inside the handler goes to the client's ``on_error`` and never to LangChain.

    Raises ImportError when ``langchain-core`` is not installed.
    """
    try:
        base: Any = importlib.import_module("langchain_core.callbacks").BaseCallbackHandler
    except ImportError as err:
        raise ImportError(
            "accredited_agentic.integrations.langchain needs the langchain-core package. "
            "Install it with: pip install langchain-core"
        ) from err

    class AccreditedCallbackHandler(base):  # type: ignore[misc]
        # A failure in a callback must not end the chain.
        raise_error = False

        def __init__(self) -> None:
            super().__init__()
            self._steps: Dict[str, _Step] = {}
            self._lock = threading.Lock()

        def _safely(self, fn: Callable[[], None]) -> None:
            try:
                fn()
            except Exception as err:
                aa._report(err)

        def _start(self, kind: str, run_id: Any, parent_run_id: Any) -> _Step:
            with self._lock:
                parent = self._steps.get(str(parent_run_id)) if parent_run_id is not None else None
            if parent is None:
                step = _Step(kind, None, f"spn_{uuid.uuid4().hex}", None)
            elif kind == "chain":
                # A chain inside the run is not a step of its own: what it calls hangs under its parent.
                step = _Step(kind, parent.root or parent, parent.span_id, parent.parent_span_id)
            else:
                step = _Step(kind, parent.root or parent, f"spn_{uuid.uuid4().hex}", parent.span_id)
            root = step.root
            step.run_id = root.run_id if root is not None else None
            with self._lock:
                self._steps[str(run_id)] = step
            return step

        def _finish(self, run_id: Any) -> Optional[_Step]:
            with self._lock:
                return self._steps.pop(str(run_id), None)

        def _trace(self, step: _Step) -> Dict[str, Any]:
            return {"runId": step.run_id, "spanId": step.span_id, "parentSpanId": step.parent_span_id}

        def _failed(self, step: _Step, error: Any, context: Optional[str]) -> Dict[str, Any]:
            known = step.failure
            kind = known[1] if known is not None and known[0] is error else classify_error(error, context)
            if step.root is not None:
                step.root.failure = (error, kind)
            return {"errorKind": kind, "errorType": _error_type(error)}

        # ---- chains: the top-level one is the run

        def on_chain_start(
            self, serialized: Any, inputs: Any, *, run_id: Any, parent_run_id: Any = None, **kwargs: Any
        ) -> None:
            def start() -> None:
                step = self._start("chain", run_id, parent_run_id)
                if step.root is not None:
                    return
                step.run_id = f"run_{uuid.uuid4().hex}"
                outer = aa.current_run()
                step.fields = {
                    "name": _name(serialized, kwargs),
                    "parentRunId": outer.run_id if outer is not None else None,
                    "sessionId": outer.session_id if outer is not None else None,
                }
                aa.observe({"type": "run.started", **self._trace(step), **step.fields})

            self._safely(start)

        def _chain_done(self, run_id: Any, error: Any) -> None:
            def done() -> None:
                step = self._finish(run_id)
                if step is None or step.root is not None:
                    return
                event = {**self._trace(step), **step.fields, "durationMs": _elapsed_ms(step.started)}
                if error is None:
                    aa.observe({"type": "run.completed", **event})
                else:
                    aa.observe({"type": "run.failed", **event, **self._failed(step, error, None)})

            self._safely(done)

        def on_chain_end(self, outputs: Any, *, run_id: Any, **kwargs: Any) -> None:
            self._chain_done(run_id, None)

        def on_chain_error(self, error: BaseException, *, run_id: Any, **kwargs: Any) -> None:
            self._chain_done(run_id, error)

        # ---- model calls

        def _model_start(self, run_id: Any, parent_run_id: Any, kwargs: Dict[str, Any]) -> None:
            def start() -> None:
                step = self._start("model", run_id, parent_run_id)
                metadata = kwargs.get("metadata") or {}
                params = kwargs.get("invocation_params") or {}
                model = read(metadata, "ls_model_name") or read(params, "model") or read(params, "model_name")
                provider = read(metadata, "ls_provider")
                step.fields = {
                    "model": model if isinstance(model, str) else None,
                    "provider": provider if isinstance(provider, str) else None,
                }

            self._safely(start)

        def on_llm_start(
            self, serialized: Any, prompts: Any, *, run_id: Any, parent_run_id: Any = None, **kwargs: Any
        ) -> None:
            self._model_start(run_id, parent_run_id, kwargs)

        def on_chat_model_start(
            self, serialized: Any, messages: Any, *, run_id: Any, parent_run_id: Any = None, **kwargs: Any
        ) -> None:
            self._model_start(run_id, parent_run_id, kwargs)

        def _step_done(self, run_id: Any, kind: str, completed: str, failed: str, more: Any, error: Any) -> None:
            def done() -> None:
                step = self._finish(run_id)
                if step is None:
                    return
                event = {**self._trace(step), **step.fields, "durationMs": _elapsed_ms(step.started)}
                if error is None:
                    aa.observe({"type": completed, **event, **more()})
                else:
                    aa.observe({"type": failed, **event, **self._failed(step, error, kind)})

            self._safely(done)

        def on_llm_end(self, response: Any, *, run_id: Any, **kwargs: Any) -> None:
            self._step_done(run_id, "model", "model.completed", "model.failed", lambda: _usage(response), None)

        def on_llm_error(self, error: BaseException, *, run_id: Any, **kwargs: Any) -> None:
            self._step_done(run_id, "model", "model.completed", "model.failed", dict, error)

        # ---- tool calls

        def on_tool_start(
            self, serialized: Any, input_str: Any, *, run_id: Any, parent_run_id: Any = None, **kwargs: Any
        ) -> None:
            def start() -> None:
                step = self._start("tool", run_id, parent_run_id)
                step.fields = {"tool": _name(serialized, kwargs) or "tool", "action": "invoke"}

            self._safely(start)

        def on_tool_end(self, output: Any, *, run_id: Any, **kwargs: Any) -> None:
            self._step_done(run_id, "tool", "action.completed", "action.failed", dict, None)

        def on_tool_error(self, error: BaseException, *, run_id: Any, **kwargs: Any) -> None:
            self._step_done(run_id, "tool", "action.completed", "action.failed", dict, error)

    return AccreditedCallbackHandler()
