import React from "react";
import "../../styles/categories.css";
export default function CatalogState({ catalog }) {
  return (
    <div className="catalog-error" role={catalog.error ? "alert" : "status"}>
      {catalog.error ? (
        <>
          <p>{catalog.error.message}</p>
          <button
            className="btn btn-secondary"
            onClick={() => catalog.refresh(true)}
          >
            Retry products and categories
          </button>
        </>
      ) : (
        <p>Loading products and categories…</p>
      )}
    </div>
  );
}
