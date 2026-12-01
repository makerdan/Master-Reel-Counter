import { Check, CircleHelp, MapPin, Ruler, ShieldCheck } from "lucide-react";
import reelSample from "./reel-field-sample.png";

const evidence = [
  {
    id: "01",
    title: "Cable jacket",
    caption: "Outer wrap intact · no cuts or abrasion",
    ref: "PARENT PIN 01",
    crop: "crop-one",
    pin: "pin-one",
    tone: "teal",
  },
  {
    id: "02",
    title: "Flange & hub",
    caption: "Hub seated; flange edge shows light handling wear",
    ref: "PARENT PIN 02",
    crop: "crop-two",
    pin: "pin-two",
    tone: "teal",
  },
  {
    id: "03",
    title: "Reel identification",
    caption: "Tag legible · reel ID matches inspection record",
    ref: "PIN REF UNAVAILABLE",
    crop: "crop-three",
    pin: "pin-missing",
    tone: "amber",
  },
];

function DetailPhoto({ crop }: { crop: string }) {
  return (
    <div className={`detail-photo ${crop}`} aria-label="Synthetic close-up detail photograph">
      <img src={reelSample} alt="" />
      <span className="photo-stamp">SAMPLE EVIDENCE</span>
    </div>
  );
}

export function ExplodedPhotoExport() {
  return (
    <main className="field-preview">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@500;600;700;800&display=swap');
        .field-preview {
          --ink: #233432;
          --ink-soft: #586965;
          --muted: #7f8b86;
          --paper: #fbfaf6;
          --canvas: #e8ece7;
          --line: #dce2dc;
          --teal: #26796e;
          --teal-pale: #e5f1ed;
          --amber: #a86a23;
          --amber-pale: #f7eedf;
          min-height: 100dvh;
          padding: clamp(16px, 3.6vw, 52px);
          display: flex;
          align-items: flex-start;
          justify-content: center;
          color: var(--ink);
          background:
            radial-gradient(ellipse at 12% 6%, rgba(255,255,255,.6), transparent 34%),
            var(--canvas);
          font-family: 'DM Sans', sans-serif;
        }
        .field-preview * { box-sizing: border-box; }
        .report-sheet {
          width: min(1240px, 100%);
          overflow: hidden;
          background: var(--paper);
          border: 1px solid #d6ddd5;
          box-shadow: 0 22px 65px rgba(46, 64, 57, .13), 0 2px 6px rgba(46,64,57,.05);
          animation: paper-in .55s cubic-bezier(.2,.7,.25,1) both;
        }
        @keyframes paper-in { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
        .report-topline {
          height: 7px;
          background: linear-gradient(90deg, #26796e 0%, #26796e 72%, #d3a052 72%, #d3a052 100%);
        }
        .sheet-inner { padding: clamp(20px, 3.2vw, 38px) clamp(20px, 3.5vw, 44px) 24px; }
        .masthead {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 20px;
          padding-bottom: 24px;
          border-bottom: 1px solid var(--line);
        }
        .eyebrow, .mono, .meta-label, .section-kicker, .photo-stamp, .reference, .doc-number {
          font-family: 'DM Mono', monospace;
          letter-spacing: .08em;
          text-transform: uppercase;
        }
        .eyebrow { display:flex; align-items:center; gap:8px; color:var(--teal); font-size:10px; font-weight:500; }
        .eyebrow-mark { width:8px; height:8px; background:var(--teal); border-radius:50% 50% 50% 2px; transform:rotate(-45deg); }
        .title-line { display:flex; align-items:baseline; gap:14px; flex-wrap:wrap; margin-top:10px; }
        h1 { margin:0; font:800 clamp(25px, 3vw, 35px)/1.08 'Manrope', sans-serif; letter-spacing:-.045em; }
        .doc-number { color:#91a09a; font-size:10px; }
        .subtitle { margin:7px 0 0; color:var(--ink-soft); font-size:13px; }
        .status-stamp {
          display:flex; flex:none; align-items:center; gap:8px;
          padding:9px 12px; border:1px solid #c8ded5; background:#edf5f1;
          color:#276b58; font:500 10px 'DM Mono', monospace; letter-spacing:.06em; text-transform:uppercase;
        }
        .status-stamp svg { width:14px; height:14px; }
        .meta-strip { display:grid; grid-template-columns:1.15fr 1fr 1fr 1fr; gap:0; padding:17px 0 20px; }
        .meta-item { padding:0 20px; border-left:1px solid var(--line); }
        .meta-item:first-child { padding-left:0; border-left:0; }
        .meta-label { display:block; color:var(--muted); font-size:9px; }
        .meta-value { display:block; margin-top:5px; color:var(--ink); font-size:12px; font-weight:600; }
        .meta-value.mono { font-size:11px; }
        .evidence-heading { display:flex; align-items:center; justify-content:space-between; margin:1px 0 11px; }
        .section-kicker { color:#65746e; font-size:10px; }
        .evidence-count { display:flex; gap:7px; align-items:center; color:#7b8982; font:10px 'DM Mono',monospace; }
        .count-rule { width:34px; height:1px; background:#b8c5be; }
        .evidence-grid {
          position:relative;
          display:grid;
          grid-template-columns:minmax(0, .91fr) minmax(0, 1.09fr);
          gap:clamp(26px, 4.7vw, 62px);
          min-height:440px;
        }
        .parent-panel { position:relative; z-index:1; min-width:0; }
        .panel-label {
          display:flex; align-items:center; justify-content:space-between;
          height:27px; margin-bottom:8px;
        }
        .label-left { display:flex; align-items:center; gap:8px; font-size:11px; font-weight:700; }
        .label-index { display:grid; place-items:center; width:20px; height:20px; border:1px solid #bfcac3; color:#5e6e67; font:10px 'DM Mono',monospace; }
        .label-note { color:#89958e; font:9px 'DM Mono',monospace; letter-spacing:.04em; text-transform:uppercase; }
        .parent-photo {
          position:relative; height:calc(100% - 35px); min-height:396px; overflow:hidden;
          border:1px solid #d5d8ce; background:#d6d5c9;
        }
        .parent-photo img { display:block; width:100%; height:100%; object-fit:cover; object-position:50% 50%; filter:saturate(.82) contrast(.98); }
        .image-ruler {
          position:absolute; left:0; right:0; bottom:0; height:26px; display:flex; align-items:center; justify-content:space-between;
          padding:0 11px; color:rgba(255,255,255,.92); background:linear-gradient(transparent,rgba(25,38,34,.68));
          font:9px 'DM Mono',monospace; letter-spacing:.06em;
        }
        .pin {
          position:absolute; z-index:3; display:flex; align-items:center; gap:5px;
          transform:translate(-50%,-50%); color:white; font:500 9px 'DM Mono',monospace;
        }
        .pin-dot {
          display:grid; place-items:center; width:25px; height:25px; border:2px solid rgba(255,255,255,.95);
          border-radius:50%; background:var(--teal); box-shadow:0 1px 5px rgba(25,42,36,.35);
        }
        .pin-tag { padding:4px 5px; background:rgba(28,53,47,.88); letter-spacing:.04em; }
        .pin-one { left:61%; top:25%; }
        .pin-two { left:75%; top:52%; }
        .detail-list { position:relative; z-index:1; display:flex; flex-direction:column; gap:9px; min-width:0; }
        .detail-card {
          position:relative; display:grid; grid-template-columns:minmax(150px, 39%) minmax(0, 1fr);
          gap:15px; min-height:137px; padding:9px; border:1px solid #dce1da; background:#fffefa;
          transition:transform .2s ease, border-color .2s ease;
        }
        .detail-card:hover { transform:translateY(-2px); border-color:#afc8bd; }
        .detail-photo { position:relative; min-height:117px; overflow:hidden; background:#c6c6b8; }
        .detail-photo img { position:absolute; display:block; width:180%; height:180%; max-width:none; object-fit:cover; filter:saturate(.8) contrast(1.03); }
        .crop-one img { left:-23%; top:-26%; }
        .crop-two img { left:-56%; top:-25%; }
        .crop-three img { left:-35%; top:-45%; }
        .photo-stamp { position:absolute; left:6px; bottom:6px; padding:3px 4px; color:#fff; background:rgba(32,48,43,.75); font-size:7px; letter-spacing:.045em; }
        .detail-copy { display:flex; flex-direction:column; justify-content:center; min-width:0; padding:2px 3px 2px 0; }
        .detail-meta { display:flex; justify-content:space-between; align-items:center; gap:5px; }
        .detail-num { color:#89958e; font:10px 'DM Mono',monospace; }
        .reference { display:inline-flex; align-items:center; gap:4px; font-size:8px; color:var(--teal); white-space:nowrap; }
        .reference svg { width:10px; height:10px; }
        .reference.missing { color:var(--amber); }
        .detail-copy h3 { margin:9px 0 4px; font:700 14px/1.2 'Manrope',sans-serif; letter-spacing:-.02em; }
        .detail-caption { margin:0; color:#64726c; font-size:10.5px; line-height:1.45; }
        .missing-note { display:flex; gap:6px; align-items:flex-start; margin-top:8px; padding:6px 7px; border-left:2px solid #c38b43; background:var(--amber-pale); color:#765326; font-size:9px; line-height:1.35; }
        .missing-note svg { flex:none; width:12px; height:12px; margin-top:1px; }
        .connector-map { position:absolute; z-index:0; inset:35px 0 0; width:100%; height:calc(100% - 35px); overflow:visible; pointer-events:none; }
        .connector { fill:none; stroke:#378779; stroke-width:1.5; stroke-dasharray:3 4; vector-effect:non-scaling-stroke; }
        .connector-fallback { stroke:#bd8b4d; }
        .connector-end { fill:#f8f5ec; stroke:#378779; stroke-width:1.5; vector-effect:non-scaling-stroke; }
        .connector-end.fallback { stroke:#bd8b4d; }
        .caption-band { display:grid; grid-template-columns:1fr auto; gap:20px; align-items:center; margin-top:15px; padding:11px 13px; border:1px solid #dce5df; background:#f1f5f1; }
        .caption-text { margin:0; color:#51645c; font-size:10px; line-height:1.45; }
        .caption-text strong { color:#334d43; }
        .scale-note { display:flex; gap:7px; align-items:center; color:#718078; font:9px 'DM Mono',monospace; white-space:nowrap; }
        .scale-note svg { width:13px; height:13px; }
        .sheet-footer { display:flex; align-items:center; justify-content:space-between; gap:16px; padding-top:16px; margin-top:19px; border-top:1px solid var(--line); }
        .footer-mark { display:flex; align-items:center; gap:8px; color:#627169; font:9px 'DM Mono',monospace; letter-spacing:.04em; text-transform:uppercase; }
        .footer-mark svg { width:14px; height:14px; color:var(--teal); }
        .footer-disclaimer { color:#98a19c; font-size:9px; text-align:right; }
        @media (max-width:760px) {
          .field-preview { padding:12px; }
          .sheet-inner { padding:21px 18px 18px; }
          .masthead { padding-bottom:17px; }
          .meta-strip { grid-template-columns:1fr 1fr; row-gap:14px; padding:15px 0 17px; }
          .meta-item:nth-child(3) { padding-left:0; border-left:0; }
          .evidence-grid { grid-template-columns:1fr; gap:15px; }
          .parent-photo { height:auto; min-height:0; aspect-ratio:1.28; }
          .connector-map { display:none; }
          .detail-list { gap:8px; }
          .detail-card { min-height:126px; grid-template-columns:minmax(120px, 36%) minmax(0, 1fr); }
          .detail-photo { min-height:106px; }
          .caption-band { grid-template-columns:1fr; gap:6px; }
        }
        @media (max-width:440px) {
          .status-stamp { padding:7px; font-size:8px; }
          .title-line { gap:8px; }
          .doc-number { font-size:8px; }
          .detail-card { grid-template-columns:112px minmax(0, 1fr); gap:10px; padding:7px; }
          .detail-copy h3 { margin-top:7px; font-size:12px; }
          .detail-caption { font-size:9px; }
          .reference { font-size:7px; }
          .footer-disclaimer { max-width:130px; }
        }
        @media (prefers-reduced-motion: reduce) { .report-sheet { animation:none; } .detail-card { transition:none; } }
      `}</style>

      <article className="report-sheet" aria-label="Wire reel field inspection photo report">
        <div className="report-topline" />
        <div className="sheet-inner">
          <header className="masthead">
            <div>
              <div className="eyebrow"><span className="eyebrow-mark" /> FIELD RECORD / PHOTO EVIDENCE</div>
              <div className="title-line">
                <h1>Reel condition report</h1>
                <span className="doc-number">SHEET 01 / 01</span>
              </div>
              <p className="subtitle">Parent view linked to close-up evidence for one inspected reel.</p>
            </div>
            <div className="status-stamp"><Check /> REVIEW READY</div>
          </header>

          <section className="meta-strip" aria-label="Sample inspection details">
            <div className="meta-item"><span className="meta-label">Reel ID</span><span className="meta-value mono">WR-48217-A</span></div>
            <div className="meta-item"><span className="meta-label">Inspection</span><span className="meta-value">14 May 2025</span></div>
            <div className="meta-item"><span className="meta-label">Site</span><span className="meta-value">North Yard · Bay 04</span></div>
            <div className="meta-item"><span className="meta-label">Evidence set</span><span className="meta-value">1 parent / 3 details</span></div>
          </section>

          <div className="evidence-heading">
            <span className="section-kicker">01 — Evidence relationship</span>
            <span className="evidence-count"><span className="count-rule" /> 04 PHOTOGRAPHS</span>
          </div>

          <section className="evidence-grid" aria-label="Parent reel photograph connected to three detail photographs">
            <svg className="connector-map" viewBox="0 0 1000 440" preserveAspectRatio="none" role="img" aria-label="Dashed lines connect reel callouts to the corresponding detail photographs">
              <path className="connector" d="M292 106 C365 106 387 76 476 76" />
              <path className="connector" d="M347 229 C394 229 415 220 476 220" />
              <path className="connector connector-fallback" d="M290 362 C372 362 390 364 476 364" />
              <circle className="connector-end" cx="476" cy="76" r="4" />
              <circle className="connector-end" cx="476" cy="220" r="4" />
              <circle className="connector-end fallback" cx="476" cy="364" r="4" />
            </svg>

            <div className="parent-panel">
              <div className="panel-label">
                <span className="label-left"><span className="label-index">P</span> Parent photograph</span>
                <span className="label-note">Overall reel view</span>
              </div>
              <div className="parent-photo">
                <img src={reelSample} alt="Synthetic field photograph showing the full wooden wire reel in a utility yard" />
                <span className="pin pin-one"><span className="pin-dot">01</span><span className="pin-tag">JACKET</span></span>
                <span className="pin pin-two"><span className="pin-dot">02</span><span className="pin-tag">HUB</span></span>
                <div className="image-ruler"><span>FIG. P · REEL WR-48217-A</span><span>OVERVIEW</span></div>
              </div>
            </div>

            <div className="detail-list">
              {evidence.map((item) => (
                <article className="detail-card" key={item.id}>
                  <DetailPhoto crop={item.crop} />
                  <div className="detail-copy">
                    <div className="detail-meta">
                      <span className="detail-num">DETAIL {item.id}</span>
                      <span className={`reference ${item.tone === "amber" ? "missing" : ""}`}>
                        {item.tone === "amber" ? <CircleHelp /> : <MapPin />}
                        {item.ref}
                      </span>
                    </div>
                    <h3>{item.title}</h3>
                    <p className="detail-caption">{item.caption}</p>
                    {item.tone === "amber" && (
                      <div className="missing-note">
                        <CircleHelp />
                        <span>Parent pin not recorded. Kept in sequence; matched by reel ID.</span>
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>

          <div className="caption-band">
            <p className="caption-text"><strong>Parent:</strong> Full reel at North Yard, Bay 04. Numbered callouts identify close-up locations; dashed leaders show the parent-to-detail relationship.</p>
            <span className="scale-note"><Ruler /> NOT TO SCALE</span>
          </div>

          <footer className="sheet-footer">
            <span className="footer-mark"><ShieldCheck /> Field inspection record <span>·</span> sample data</span>
            <span className="footer-disclaimer">Synthetic imagery for layout review · not an export</span>
          </footer>
        </div>
      </article>
    </main>
  );
}
