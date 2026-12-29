"""Optional adapters for provider clients and frameworks.

None of them is imported by the core, and none imports a provider library when it is loaded:

- :mod:`accredited_agentic.integrations.anthropic` and :mod:`accredited_agentic.integrations.openai` patch
  the client object you pass in, by the shape of its methods.
- :mod:`accredited_agentic.integrations.langchain` imports ``langchain_core`` only when you ask for the
  callback handler.
"""
