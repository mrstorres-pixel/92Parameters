import React, { useState } from "react";
import Modal from "../common/Modal";
import { api } from "../../utils/secureApi";
import { useCatalogStore } from "../../stores/catalogStore";
import "../../styles/categories.css";
export default function CategoryManager({ onClose }) {
  const { data, status, error: loadError, refresh, accept } = useCatalogStore();
  const [name, setName] = useState(""),
    [parent, setParent] = useState(""),
    [removing, setRemoving] = useState(null),
    [destination, setDestination] = useState(""),
    [sub, setSub] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const categories = data?.categories || [],
    mains = categories.filter((c) => c.parent_id === null);
  async function save(remove = false) {
    if (busy || !data) return;
    setBusy(true);
    setError("");
    try {
      const next = await api(
        remove ? `pos-categories/${removing.id}/remove` : "pos-categories",
        {
          method: "POST",
          body: remove
            ? {
                revision: data.revision,
                destinationId: destination ? Number(destination) : null,
                subcategoryId: sub ? Number(sub) : null,
              }
            : {
                name,
                parentId: parent ? Number(parent) : null,
                revision: data.revision,
              },
        },
      );
      accept(next);
      setName("");
      setRemoving(null);
      setDestination("");
      setSub("");
    } catch (e) {
      setError(e.message);
      if (e.status === 409) {
        setRemoving(null);
        await refresh(true);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Manage POS categories"
      large
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <button className="btn btn-secondary" disabled={busy} onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="category-manager" aria-busy={busy}>
        {loadError ? (
          <div role="alert">
            <p>{loadError.message}</p>
            <button className="btn btn-secondary" onClick={() => refresh(true)}>
              Retry categories
            </button>
          </div>
        ) : status === "loading" ? (
          <p role="status">Loading categories…</p>
        ) : (
          <>
            {removing ? (
              <section aria-label="Remove category">
                <h3>Remove {removing.name}?</h3>
                <p>
                  {removing.productCount} product
                  {removing.productCount === 1 ? "" : "s"} will be moved.
                  Products and past receipts are kept.
                  {removing.parent_id === null
                    ? " Its subcategories will also be removed."
                    : ""}
                </p>
                {removing.productCount > 0 && (
                  <>
                    <label>
                      Move to category
                      <select
                        aria-label="Move to category"
                        value={destination}
                        onChange={(e) => {
                          setDestination(e.target.value);
                          setSub("");
                        }}
                        disabled={busy}
                      >
                        <option value="">Choose category…</option>
                        {mains
                          .filter((c) => c.id !== removing.id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Move to subcategory
                      <select
                        aria-label="Move to subcategory"
                        value={sub}
                        onChange={(e) => setSub(e.target.value)}
                        disabled={!destination || busy}
                      >
                        <option value="">No subcategory</option>
                        {categories
                          .filter(
                            (c) =>
                              c.parent_id === Number(destination) &&
                              c.id !== removing.id,
                          )
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  </>
                )}
                <div className="category-actions">
                  <button
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => setRemoving(null)}
                  >
                    Cancel removal
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={
                      busy || (removing.productCount > 0 && !destination)
                    }
                    onClick={() => save(true)}
                  >
                    {busy ? "Saving…" : "Confirm removal"}
                  </button>
                </div>
              </section>
            ) : (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    save();
                  }}
                >
                  <label>
                    Category level
                    <select
                      aria-label="Category level"
                      value={parent}
                      disabled={busy}
                      onChange={(e) => setParent(e.target.value)}
                    >
                      <option value="">New main category</option>
                      {mains.map((c) => (
                        <option key={c.id} value={c.id}>
                          Subcategory of {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Name
                    <input
                      aria-label="Category name"
                      value={name}
                      maxLength={60}
                      disabled={busy}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </label>
                  <button
                    className="btn btn-primary"
                    disabled={busy || !name.trim()}
                  >
                    {busy
                      ? "Saving…"
                      : parent
                        ? "Add subcategory"
                        : "Add category"}
                  </button>
                </form>
                {mains.length === 1 && (
                  <p>
                    Keep at least one main category. Add another before removing
                    this one.
                  </p>
                )}
                <ul className="category-list">
                  {mains.map((main) => (
                    <li key={main.id}>
                      <div className="category-row">
                        <strong>{main.name}</strong>
                        <span>{main.productCount} products</span>
                        <button
                          className="btn btn-secondary"
                          disabled={busy || mains.length === 1}
                          aria-label={`Remove category ${main.name}`}
                          onClick={() => {
                            setRemoving(main);
                            setError("");
                          }}
                        >
                          Remove
                        </button>
                      </div>
                      <ul>
                        {categories
                          .filter((c) => c.parent_id === main.id)
                          .map((c) => (
                            <li className="category-row" key={c.id}>
                              <span>{c.name}</span>
                              <span>{c.productCount} products</span>
                              <button
                                className="btn btn-secondary"
                                disabled={busy}
                                aria-label={`Remove subcategory ${c.name} from ${main.name}`}
                                onClick={() => {
                                  setRemoving(c);
                                  setError("");
                                }}
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
            {/Review product reporting/.test(error) && (
              <>
                {" "}
                <a href="#/products" onClick={onClose}>
                  Review product reporting
                </a>
              </>
            )}
          </p>
        )}
      </div>
    </Modal>
  );
}
