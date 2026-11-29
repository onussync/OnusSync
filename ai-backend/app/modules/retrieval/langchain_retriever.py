"""LangChain BaseRetriever wrapping OnusSync scoped Qdrant + PostgreSQL retrieval."""

from typing import Any

import httpx2
from langchain_core.callbacks import (
    AsyncCallbackManagerForRetrieverRun,
    CallbackManagerForRetrieverRun,
)
from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from pydantic import ConfigDict, Field

from app.core.config import Settings
from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.integrations.qdrant_client import QdrantVectorStore
from app.modules.retrieval.schemas import (
    AiRetrieveRequest,
    AiRetrieveResponse,
    ValidatedRetrievalResult,
)
from app.modules.retrieval.service import perform_scoped_retrieval


def validated_result_to_document(item: ValidatedRetrievalResult) -> Document:
    """Convert a PostgreSQL-validated retrieval chunk into a LangChain Document."""
    return Document(
        page_content=item.chunk_text,
        metadata={
            "document_id": str(item.document_id),
            "document_version_id": str(item.document_version_id),
            "chunk_id": str(item.chunk_id),
            "title": item.title,
            "source_filename": item.source_filename,
            "version_number": item.version_number,
            "heading_path": list(item.heading_path),
            "score": item.score,
            "visibility": item.visibility,
            "location_id": str(item.location_id) if item.location_id is not None else None,
            "validated_result": item,
        },
    )


class ScopedKnowledgeRetriever(BaseRetriever):
    """Async LangChain retriever delegating strictly to perform_scoped_retrieval()."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    retrieve_request: AiRetrieveRequest
    settings: Settings
    embedding_adapter: Any | None = None
    qdrant_store: Any | None = None
    backend_transport: Any | None = None
    last_response: AiRetrieveResponse | None = Field(default=None, exclude=True)

    def _get_relevant_documents(
        self,
        query: str,
        *,
        run_manager: CallbackManagerForRetrieverRun,
    ) -> list[Document]:
        raise NotImplementedError(
            "ScopedKnowledgeRetriever is async-only; use ainvoke()."
        )

    async def _aget_relevant_documents(
        self,
        query: str,
        *,
        run_manager: AsyncCallbackManagerForRetrieverRun,
    ) -> list[Document]:
        scoped_request = self.retrieve_request.model_copy(
            update={"query": query[:2000]}
        )
        response = await perform_scoped_retrieval(
            scoped_request,
            self.settings,
            embedding_adapter=self.embedding_adapter,
            qdrant_store=self.qdrant_store,
            backend_transport=self.backend_transport,
        )
        self.last_response = response
        return [validated_result_to_document(item) for item in response.results]
