import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import QRCode from "qrcode";
import { isAxiosError } from "axios";
import type { Client } from "../types";
import { apiClient, getApiError } from "../services/api";
import { readTill, writeTill } from "../services/till";
import "./posinterface.css";

type Screen = "home" | "register" | "scan" | "profile" | "created";
type CameraState = "opening" | "ready" | "error";
type BarcodeResult = { rawValue: string };
type BarcodeDetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<BarcodeResult[]>;
};
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

const clientIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emptyClientForm = { name: "", phone: "", notes: "" };

const clientIdFromQr = (value: string) => {
  const raw = value.trim();
  if (clientIdPattern.test(raw)) return raw;

  try {
    const url = new URL(raw);
    const match = url.pathname.match(/^\/carte\/([0-9a-f-]{36})\/?$/i);
    return match && clientIdPattern.test(match[1]) ? match[1] : null;
  } catch {
    return null;
  }
};

const ActionIcon = ({ kind }: { kind: "new" | "scan" }) => (
  <span className="pos-action-icon" aria-hidden="true">
    {kind === "new" ? (
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M12 5v14M5 12h14" />
      </svg>
    ) : (
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
        <path d="M8 8h8v8H8zM10 10h4v4h-4z" />
      </svg>
    )}
  </span>
);

export const PosInterfacePage = () => {
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [client, setClient] = useState<Client | null>(null);
  const [form, setForm] = useState(emptyClientForm);
  const [saving, setSaving] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [duplicate, setDuplicate] = useState<Client | null>(null);
  const [qrImage, setQrImage] = useState("");
  const [qrError, setQrError] = useState("");
  const [cameraState, setCameraState] = useState<CameraState>("opening");
  const [scanMessage, setScanMessage] = useState("");
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Client[]>([]);
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(false);
  const [checkoutWarning, setCheckoutWarning] = useState("");
  const cameraSupported =
    typeof window !== "undefined" &&
    Boolean((window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector) &&
    Boolean(navigator.mediaDevices?.getUserMedia);

  const identifyClient = useCallback(async (value: string) => {
    const id = clientIdFromQr(value);
    if (!id) {
      setScanMessage("That QR code is not a BEL'OR client code. Try another scan.");
      return false;
    }

    try {
      const { data } = await apiClient.get<Client>(`/clients/${id}`);
      if (data.archivedAt) {
        setScanMessage("This client profile is archived. Ask an administrator for assistance.");
        return false;
      }
      setClient(data);
      setScreen("profile");
      setScanMessage("");
      return true;
    } catch (requestError) {
      const status = isAxiosError(requestError) ? requestError.response?.status : undefined;
      setScanMessage(
        status === 404 || status === 400
          ? "No active client matches this QR code. Try another scan."
          : getApiError(requestError, "We could not verify this client. Please try again."),
      );
      return false;
    }
  }, []);

  useEffect(() => {
    if (screen !== "scan") return;

    let active = true;
    let stream: MediaStream | null = null;
    let scanTimer: number | undefined;
    let busy = false;
    const video = videoRef.current;
    const Detector = (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;

    if (!Detector || !navigator.mediaDevices?.getUserMedia) return;

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then(async (cameraStream) => {
        if (!active) {
          cameraStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = cameraStream;
        if (!video) throw new Error("Scanner preview is unavailable");
        video.srcObject = cameraStream;
        await video.play();
        if (!active) return;
        setCameraState("ready");
        const detector = new Detector({ formats: ["qr_code"] });
        scanTimer = window.setInterval(() => {
          if (busy || !video.videoWidth) return;
          busy = true;
          detector
            .detect(video)
            .then(async (codes) => {
              const value = codes[0]?.rawValue;
              if (!value || !active) {
                busy = false;
                return;
              }
              const verified = await identifyClient(value);
              if (!verified) busy = false;
            })
            .catch(() => {
              if (active) setScanMessage("The camera could not read that code. Center it in the frame and try again.");
              busy = false;
            });
        }, 300);
      })
      .catch((cameraError: unknown) => {
        if (!active) return;
        setCameraState("error");
        const name = cameraError instanceof DOMException ? cameraError.name : "";
        setScanMessage(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Camera permission was denied. Allow camera access in your browser settings, or use manual client lookup."
            : name === "NotFoundError"
              ? "No camera was found. Use manual client lookup below."
              : "The camera could not be opened. Check browser permissions or use manual client lookup.",
        );
      });

    return () => {
      active = false;
      if (scanTimer !== undefined) window.clearInterval(scanTimer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
    };
  }, [screen, identifyClient]);

  useEffect(() => {
    if (screen !== "created" || !client) return;
    let active = true;
    QRCode.toDataURL(client.id, {
      width: 280,
      margin: 2,
      color: { dark: "#111111", light: "#ffffff" },
    })
      .then((image) => {
        if (active) setQrImage(image);
      })
      .catch(() => {
        if (active) setQrError("The client was registered, but their QR code could not be generated.");
      });
    return () => {
      active = false;
    };
  }, [screen, client]);

  const registerClient = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setRegistrationError("");
    setDuplicate(null);
    try {
      const { data: matches } = await apiClient.get<Client[]>("/clients/search", {
        phone: form.phone.trim(),
      });
      const existing = matches.find((entry) => !entry.archivedAt);
      if (existing) {
        setDuplicate(existing);
        setRegistrationError("A client already uses this phone number. Open their existing profile instead.");
        return;
      }

      const { data } = await apiClient.post<Client>("/clients", {
        name: form.name.trim(),
        phone: form.phone.trim(),
        notes: form.notes.trim() || undefined,
      });
      setClient(data);
      setScreen("created");
      setForm(emptyClientForm);
    } catch (requestError) {
      setRegistrationError(getApiError(requestError, "Could not register this client. Please check the details and try again."));
    } finally {
      setSaving(false);
    }
  };

  const searchClients = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!search.trim()) return;
    setSearching(true);
    setSearchError("");
    setSearchResults([]);
    try {
      const { data } = await apiClient.get<Client[]>("/clients/search", { q: search.trim() });
      setSearchResults(data.filter((entry) => !entry.archivedAt));
      if (!data.some((entry) => !entry.archivedAt)) setSearchError("No active clients matched that name or phone number.");
    } catch (requestError) {
      setSearchError(getApiError(requestError, "Client lookup failed. Please try again."));
    } finally {
      setSearching(false);
    }
  };

  const openCheckout = () => {
    if (!client) return;
    const till = readTill();
    if (till.cart.length > 0 && till.clientId && till.clientId !== client.id) {
      setCheckoutWarning("The cashier already has items linked to another client. Review that transaction before changing its client.");
      return;
    }
    writeTill({ ...till, clientId: client.id, guestClientName: "" });
    navigate("/caisse");
  };

  const printQr = () => {
    const cleanup = () => document.body.classList.remove("printing-client-qr");
    document.body.classList.add("printing-client-qr");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  };

  const reset = () => {
    setScreen("home");
    setClient(null);
    setForm(emptyClientForm);
    setRegistrationError("");
    setDuplicate(null);
    setQrImage("");
    setQrError("");
    setSearch("");
    setSearchResults([]);
    setSearchError("");
    setCheckoutWarning("");
  };

  return (
    <div className="pos-page">
      <header className="pos-topbar">
        <Link className="pos-back-link" to="/dashboard" aria-label="Back to dashboard">
          <span aria-hidden="true">←</span> Dashboard
        </Link>
        <span className="pos-staff-label">Reception · Client desk</span>
      </header>

      <section className="pos-shell">
        <header className="pos-branding">
          <img className="pos-logo" src="/app-icon.png" alt="Bel'Or logo" />
          <p className="pos-brand-name">BEL'OR</p>
          <p className="pos-eyebrow">Stander Beauty</p>
          <span className="pos-brand-rule" aria-hidden="true" />
          <p className="pos-eyebrow">Salon client services</p>
          <h1>Client Check-in</h1>
          <p className="pos-intro">Welcome. Register a new client or scan an existing client&apos;s QR code.</p>
        </header>

        {screen === "home" && (
          <div className="pos-actions">
            <button type="button" className="pos-action-card" onClick={() => setScreen("register")}>
              <ActionIcon kind="new" />
              <span className="pos-action-copy">
                <strong>New Client</strong>
                <small>Create a client profile and issue their QR code.</small>
              </span>
              <span className="pos-action-arrow" aria-hidden="true">→</span>
            </button>
            <button type="button" className="pos-action-card" onClick={() => {
              setCameraState("opening");
              setScanMessage("");
              setScreen("scan");
            }}>
              <ActionIcon kind="scan" />
              <span className="pos-action-copy">
                <strong>Scan Client QR</strong>
                <small>Identify a returning client or look them up manually.</small>
              </span>
              <span className="pos-action-arrow" aria-hidden="true">→</span>
            </button>
          </div>
        )}

        {screen === "register" && (
          <section className="pos-panel" aria-labelledby="pos-register-title">
            <div className="pos-panel-heading">
              <div>
                <p className="pos-section-kicker">Client registration</p>
                <h2 id="pos-register-title">New client details</h2>
              </div>
              <button type="button" className="pos-text-button" onClick={reset}>Cancel</button>
            </div>
            <p className="pos-muted">Enter the details supported by the client record. Phone number must be unique.</p>
            <form className="pos-form" onSubmit={registerClient}>
              <label>
                Full name
                <input
                  required
                  maxLength={120}
                  autoComplete="name"
                  value={form.name}
                  onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))}
                />
              </label>
              <label>
                Phone number
                <input
                  required
                  maxLength={40}
                  type="tel"
                  autoComplete="tel"
                  value={form.phone}
                  onChange={(event) => {
                    setForm((value) => ({ ...value, phone: event.target.value }));
                    setDuplicate(null);
                    setRegistrationError("");
                  }}
                />
              </label>
              <label>
                Notes <span className="pos-optional">Optional</span>
                <textarea
                  maxLength={2000}
                  rows={3}
                  placeholder="Preferences or other useful client notes"
                  value={form.notes}
                  onChange={(event) => setForm((value) => ({ ...value, notes: event.target.value }))}
                />
              </label>
              {registrationError && (
                <div className="pos-alert" role="alert">
                  <p>{registrationError}</p>
                  {duplicate && (
                    <button type="button" className="pos-inline-button" onClick={() => void identifyClient(duplicate.id)}>
                      Open {duplicate.name}&apos;s profile
                    </button>
                  )}
                </div>
              )}
              <div className="pos-form-actions">
                <button type="button" className="pos-button pos-button-secondary" onClick={reset}>Back</button>
                <button type="submit" className="pos-button pos-button-primary" disabled={saving}>
                  {saving ? "Checking and saving…" : "Register client"}
                </button>
              </div>
            </form>
          </section>
        )}

        {screen === "scan" && (
          <section className="pos-panel" aria-labelledby="pos-scan-title">
            <div className="pos-panel-heading">
              <div>
                <p className="pos-section-kicker">Returning client</p>
                <h2 id="pos-scan-title">Scan a client QR code</h2>
              </div>
              <button type="button" className="pos-text-button" onClick={reset}>Close</button>
            </div>
            <div className={`pos-scanner${cameraState === "ready" ? " is-active" : ""}`}>
              <video ref={videoRef} className="pos-video" muted playsInline aria-label="QR code camera preview" />
              {cameraState === "ready" ? (
                <div className="pos-scan-frame" aria-hidden="true"><span /></div>
              ) : (
                <div className="pos-camera-placeholder">
                  <span className="pos-camera-symbol" aria-hidden="true">⌗</span>
                  <p>{cameraSupported && cameraState === "opening" ? "Opening camera…" : "Camera scan unavailable"}</p>
                </div>
              )}
              <span className="pos-camera-status">
                {cameraState === "ready"
                  ? "Position the QR code inside the frame"
                  : cameraSupported
                    ? "Camera QR scanning"
                    : "Use manual lookup below"}
              </span>
            </div>
            {scanMessage && <p className="pos-alert" role="status">{scanMessage}</p>}
            {!cameraSupported && (
              <p className="pos-muted">This browser does not support built-in QR scanning. Use manual lookup below or try a supported browser.</p>
            )}

            <div className="pos-manual-lookup">
              <div>
                <h3>Manual client lookup</h3>
                <p className="pos-muted">Search by client name or phone number if scanning is unavailable.</p>
              </div>
              <form className="pos-search-form" onSubmit={(event) => void searchClients(event)}>
                <input
                  type="search"
                  aria-label="Search clients by name or phone"
                  placeholder="Name or phone number"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <button type="submit" className="pos-button pos-button-primary" disabled={searching || !search.trim()}>
                  {searching ? "Searching…" : "Search"}
                </button>
              </form>
              {searchError && <p className="pos-alert" role="status">{searchError}</p>}
              {searchResults.length > 0 && (
                <ul className="pos-search-results" aria-label="Matching clients">
                  {searchResults.map((result) => (
                    <li key={result.id}>
                      <span><strong>{result.name}</strong><small>{result.phone}</small></span>
                      <button type="button" className="pos-inline-button" onClick={() => void identifyClient(result.id)}>Select client</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {(screen === "profile" || screen === "created") && client && (
          <section className="pos-panel pos-client-result" aria-live="polite">
            <div className="pos-success-mark" aria-hidden="true">✓</div>
            <p className="pos-success-label">
              {screen === "created" ? "Client registered successfully" : "Client successfully identified!"}
            </p>
            <h2>{client.name}</h2>
            <div className="pos-client-details">
              <p><span>Phone</span><strong>{client.phone}</strong></p>
              <p><span>Loyalty points</span><strong>{Number(client.loyaltyPoints ?? 0)}</strong></p>
            </div>
            {screen === "created" && (
              <div className="pos-qr-card">
                <p className="pos-section-kicker">Client QR code</p>
                {qrImage ? (
                  <img className="pos-qr-image" src={qrImage} alt={`Secure client identifier QR code for ${client.name}`} />
                ) : qrError ? (
                  <p className="pos-alert" role="alert">{qrError}</p>
                ) : (
                  <p className="pos-muted">Preparing QR code…</p>
                )}
                <p className="pos-muted">This code contains only a client identifier, not personal details.</p>
                {qrImage && <button type="button" className="pos-button pos-button-secondary" onClick={printQr}>Print QR code</button>}
              </div>
            )}
            {checkoutWarning && (
              <p className="pos-alert" role="alert">
                {checkoutWarning} <Link to="/caisse" className="pos-inline-button">Review cashier</Link>
              </p>
            )}
            <div className="pos-form-actions pos-result-actions">
              <button type="button" className="pos-button pos-button-secondary" onClick={reset}>Back to check-in</button>
              <button type="button" className="pos-button pos-button-primary" onClick={openCheckout}>
                Continue to checkout
              </button>
            </div>
          </section>
        )}

        <footer className="pos-footer">
          <span>BEL'OR</span>
          <span aria-hidden="true">·</span>
          <span>Client Management</span>
        </footer>
      </section>
    </div>
  );
};
