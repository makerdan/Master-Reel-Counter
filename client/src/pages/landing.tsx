import { useState } from "react";
const reelIconPath = "/favicon.png";
import {
  Camera, Search, FileText, Users, Link2, Shield,
  Download, ScanLine, GalleryHorizontalEnd, FileSpreadsheet,
  Layers, AlertTriangle, Send, WifiOff, Smartphone,
  FolderOpen, Trash2, BarChart3, Lock, Undo2,
  Zap, ArrowRight, ChevronDown, ClipboardCheck, CopyCheck,
  HelpCircle, Scale
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const coreFeatures = [
  {
    icon: Camera,
    title: "Photo Annotation & Detail Linking",
    description: "Upload rack and pallet photos, place color-coded pins on each reel with zoom, pan, and rotate controls, and link close-up detail shots directly to parent overview photos.",
  },
  {
    icon: ScanLine,
    title: "AI-Assisted Label Scanning",
    description: "Draft catalog codes, footage, and tag numbers from reel label photos while online, then review and confirm every extracted field before saving.",
    badge: "AI",
  },
  {
    icon: Search,
    title: "1,100+ Built-In & Shared Catalogs",
    description: "Auto-fill vendor, footage, wire type, gauge, and color from 1,100+ built-in wire entries plus shared custom catalog entries your team maintains.",
  },
  {
    icon: Layers,
    title: "Green-Sticker Receiving Workflow",
    description: "Move quickly through receiving dock counts with a compact single-photo layout, auto-incrementing sections, and AI-assisted green-sticker label drafting.",
  },
  {
    icon: CopyCheck,
    title: "Heuristic Duplicate Detection",
    description: "Surface potential overlapping pins and same-reel duplicates automatically so your team can verify, merge, or dismiss them before finalizing counts.",
  },
  {
    icon: GalleryHorizontalEnd,
    title: "Photos Reel Navigation",
    description: "Browse every photo in a session grouped by aisle and section, and tap any section heading to jump straight into its annotation view.",
  },
];

const mobileFeatures = [
  {
    icon: Zap,
    title: "Background Upload Queue",
    description: "Set your aisle in Mobile Flow and keep photographing sections at floor pace while a background queue uploads images without blocking your next shot.",
  },
  {
    icon: WifiOff,
    title: "IndexedDB Offline-Queued Capture",
    description: "Capture photos and draft entries when warehouse signal drops. Items queue locally in IndexedDB and sync automatically on reconnect; AI scanning and exports run online.",
  },
  {
    icon: Smartphone,
    title: "Installable Web App (PWA)",
    description: "Add Master Reel Counter to phone or tablet home screens straight from the browser for full-screen floor capture with no app store required.",
  },
  {
    icon: HelpCircle,
    title: "Documentation-Grounded AI Help",
    description: "Ask workflow questions inside the app using a documentation-grounded AI assistant that answers directly from Master Reel Counter's guides.",
    badge: "AI",
  },
];

const collaborationFeatures = [
  {
    icon: Users,
    title: "Real-Time WebSocket Sync & Presence",
    description: "See entry edits, photo uploads, and live teammate presence across the session over WebSockets so floor counters and reviewers stay in sync.",
  },
  {
    icon: Link2,
    title: "Role-Based Invites & Guest Links",
    description: "Assign owner, editor, or viewer roles by username, email, or shareable link — or issue scoped guest session links for temporary collaborators.",
  },
  {
    icon: ClipboardCheck,
    title: "Structured Team Review & Flags",
    description: "Flag questionable reels, attach close-up detail shots, and record approve or flag verdicts across your team until every discrepancy is resolved.",
  },
  {
    icon: Lock,
    title: "Comments, Activity & Session Locking",
    description: "Leave threaded comments on entries and photos, trace changes in a timestamped activity log, and lock finalized sessions against accidental edits.",
  },
];

const exportFeatures = [
  {
    icon: FileText,
    title: "Background PDF Audit Jobs",
    description: "Generate Standard or Exploded annotated PDF audit reports in Full or Standard quality via background jobs, complete with pin markers, flags, and footage totals.",
  },
  {
    icon: Scale,
    title: "Inventory Comparison",
    description: "Upload expected inventory spreadsheets in Final Results to reconcile counted footage against book stock and pinpoint positive or negative variances.",
  },
  {
    icon: FileSpreadsheet,
    title: "Excel Workbooks & Email Summaries",
    description: "Download formatted .xlsx workbooks grouped by aisle and section with grand totals, or send structured session summaries by email.",
  },
  {
    icon: BarChart3,
    title: "Statistics Dashboard",
    description: "Track counting volume and data quality across sessions — total reels, footage, photos, vendor breakdowns, review outcomes, and activity trends.",
  },
];

const managementFeatures = [
  {
    icon: Shield,
    title: "Optional AES-256-GCM Field Encryption",
    description: "Enable optional AES-256-GCM encryption at rest on sensitive fields such as reel tags and manufacturer details when your workflow requires extra protection.",
  },
  {
    icon: FolderOpen,
    title: "Folders & Workspace Organization",
    description: "Group sessions into nested folders by warehouse, project, or cycle count, and drag sessions between folders as counts progress.",
  },
  {
    icon: Trash2,
    title: "30-Day Trash & Recovery",
    description: "Deleted sessions move to a 30-day Trash instead of disappearing immediately, letting you restore accidental deletions or purge them when ready.",
  },
  {
    icon: Undo2,
    title: "Session Undo & Redo",
    description: "Step backward or forward through entry creations, edits, and deletions with a session-level undo/redo stack.",
  },
];

const steps = [
  { step: "1", title: "Set Up Session & Access", detail: "Create a counting session, organize it into folders, and invite your crew with role-based access or scoped guest session links." },
  { step: "2", title: "Capture, Pin & Scan", detail: "Snap aisles in Mobile Flow or Receiving Mode, pin each reel, and fill wire specs from 1,100+ catalog entries or AI-assisted label scanning with human confirmation." },
  { step: "3", title: "Detect Duplicates & Review", detail: "Catch overlapping pins with heuristic duplicate detection, flag issues with linked detail shots, and verify counts through structured team review." },
  { step: "4", title: "Reconcile & Export", detail: "Run Inventory Comparison against expected stock, then generate background Standard or Exploded PDF audit reports, Excel workbooks, or email summaries." },
];

const stats = [
  { value: "1,100+", label: "Built-In Wire Catalog Entries" },
  { value: "5", label: "Workflow Views" },
  { value: "PDF & Excel", label: "Annotated Audit Exports" },
  { value: "AES-256-GCM", label: "Optional Field Encryption" },
];

function FeatureSection({
  id,
  title,
  subtitle,
  features,
  className = "",
}: {
  id?: string;
  title: string;
  subtitle: string;
  features: { icon: any; title: string; description: string; badge?: string }[];
  className?: string;
}) {
  return (
    <section id={id} className={`py-16 px-4 ${className}`}>
      <div className="max-w-5xl mx-auto">
        <h2 className="text-2xl font-bold text-center mb-2 text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground text-center mb-10 max-w-lg mx-auto">{subtitle}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {features.map((feature) => (
            <Card key={feature.title} className="border-border/60 hover:border-amber-500/30 transition-colors" data-testid={`card-feature-${feature.title.toLowerCase().replace(/\s+/g, "-")}`}>
              <CardContent className="p-5 flex gap-4 items-start">
                <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 shrink-0">
                  <feature.icon className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="font-semibold text-sm">{feature.title}</h3>
                    {feature.badge && (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/25">
                        {feature.badge}
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed">{feature.description}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </section>
  );
}

function ContactSection() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = `Name: ${encodeURIComponent(name)}%0AEmail: ${encodeURIComponent(email)}%0A%0A${encodeURIComponent(message)}`;
    window.location.href = `mailto:makerdantheman@gmail.com?subject=${encodeURIComponent(`Contact from ${name}`)}&body=${body}`;
  };

  return (
    <section id="contact" className="bg-muted/50 py-16 px-4 border-t">
      <div className="max-w-xl mx-auto text-center space-y-6">
        <h2 className="text-2xl font-bold text-foreground">Get In Touch</h2>
        <p className="text-sm text-muted-foreground">Questions about workflows, testing access, or warehouse deployment? Send us a message.</p>

        <form onSubmit={handleSubmit} className="space-y-4 text-left">
          <div>
            <label htmlFor="contact-name" className="block text-sm font-medium text-foreground mb-1">Name</label>
            <input
              id="contact-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/40"
              placeholder="Your name"
              data-testid="input-contact-name"
            />
          </div>
          <div>
            <label htmlFor="contact-email" className="block text-sm font-medium text-foreground mb-1">Email</label>
            <input
              id="contact-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/40"
              placeholder="you@example.com"
              data-testid="input-contact-email"
            />
          </div>
          <div>
            <label htmlFor="contact-message" className="block text-sm font-medium text-foreground mb-1">Message</label>
            <textarea
              id="contact-message"
              required
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-500/40 resize-none"
              placeholder="How can we help?"
              data-testid="input-contact-message"
            />
          </div>
          <div className="flex justify-center">
            <Button type="submit" className="bg-amber-600 border-amber-700 text-white" data-testid="button-contact-send">
              <Send className="h-4 w-4 mr-2" />
              Send Message
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}

export default function Landing({ signInHref = `${basePath}/sign-in` }: { signInHref?: string }) {
  return (
    <div className="min-h-screen flex flex-col">
      <div className="relative flex flex-col">
        <div className="absolute inset-0 bg-gradient-to-br from-neutral-900 via-stone-900 to-amber-950" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_rgba(180,100,30,0.15),_transparent_60%)]" />

        <div className="relative z-10 bg-amber-500 text-black px-4 py-2.5 text-center" data-testid="banner-testing">
          <div className="flex items-center justify-center gap-2 text-sm font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Undergoing Final Testing — This app is not open for general use yet.</span>
          </div>
        </div>

        <header className="relative z-10 flex items-center justify-between gap-2 p-4 max-w-6xl mx-auto w-full">
          <div className="flex items-center gap-2">
            <img src={reelIconPath} className="h-5 w-5 rounded" alt="" />
            <span className="text-sm font-semibold text-amber-100/80 tracking-wide">Master Reel Counter</span>
          </div>
          <nav className="hidden md:flex items-center gap-6 text-sm text-amber-100/60">
            <a href="#how-it-works" className="hover:text-amber-200 transition-colors" data-testid="link-nav-how">How It Works</a>
            <a href="#features" className="hover:text-amber-200 transition-colors" data-testid="link-nav-features">Features</a>
            <a href="#contact" className="hover:text-amber-200 transition-colors" data-testid="link-nav-contact">Contact</a>
          </nav>
          <ThemeToggle />
        </header>

        <main className="relative z-10 flex flex-col items-center justify-center px-4 py-20 md:py-28">
          <div className="max-w-3xl w-full text-center space-y-8" style={{ animation: "slideIn 0.5s ease-out" }}>
            <div className="flex items-center justify-center gap-3 mb-2">
              <img src={reelIconPath} className="h-72 w-72 rounded-2xl" alt="Master Reel Counter" />
            </div>

            <h1 className="text-4xl md:text-6xl font-bold text-white tracking-tight leading-tight" data-testid="text-app-title">
              Master Reel Counter
            </h1>

            <p className="text-lg md:text-xl text-amber-100/70 max-w-2xl mx-auto leading-relaxed">
              Count warehouse wire reels faster with visual photo annotation, AI-assisted label scanning, live team sync, Inventory Comparison, and audit-ready PDF and Excel reports — backed by offline-queued local capture when signal drops.
            </p>

            <div className="flex items-center justify-center gap-3 flex-wrap pt-4">
              <a href={signInHref}>
                <Button size="lg" data-testid="button-login" className="bg-amber-600 border-amber-700 text-white h-12 px-8 text-base">
                  Sign In
                  <ArrowRight className="h-4 w-4 ml-2" />
                </Button>
              </a>
            </div>

            <div className="flex items-center justify-center gap-8 flex-wrap pt-6 text-sm text-amber-200/50">
              <span className="flex items-center gap-1.5"><ScanLine className="h-3.5 w-3.5" /> AI-assisted label scanning</span>
              <span className="flex items-center gap-1.5"><Users className="h-3.5 w-3.5" /> Live WebSocket team sync</span>
              <span className="flex items-center gap-1.5"><Download className="h-3.5 w-3.5" /> PDF & Excel audit exports</span>
              <span className="flex items-center gap-1.5"><WifiOff className="h-3.5 w-3.5" /> Offline-queued capture</span>
            </div>

            <a href="#how-it-works" className="inline-flex items-center gap-1 text-amber-200/40 hover:text-amber-200/60 transition-colors pt-4" data-testid="link-scroll-down">
              <ChevronDown className="h-5 w-5 animate-bounce" />
            </a>
          </div>
        </main>
      </div>

      <section className="bg-background py-10 px-4 border-b">
        <div className="max-w-4xl mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            {stats.map((stat) => (
              <div key={stat.label} className="text-center" data-testid={`stat-${stat.label.toLowerCase().replace(/\s+/g, "-")}`}>
                <div className="text-xl sm:text-2xl md:text-3xl font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap">{stat.value}</div>
                <div className="text-xs text-muted-foreground mt-1">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="how-it-works" className="bg-muted/50 py-16 px-4 border-b">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl font-bold text-center mb-2 text-foreground">How It Works</h2>
          <p className="text-sm text-muted-foreground text-center mb-10 max-w-md mx-auto">From warehouse floor capture to reconciled audit reports in four structured steps.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {steps.map((s, i) => (
              <div key={s.step} className="relative flex flex-col items-center text-center space-y-3 p-6 rounded-lg border border-border/50 bg-background" data-testid={`step-${s.step}`}>
                <div className="h-10 w-10 rounded-full bg-amber-600/15 border border-amber-600/25 flex items-center justify-center text-amber-600 font-bold text-sm">
                  {s.step}
                </div>
                <h3 className="font-semibold text-sm">{s.title}</h3>
                <p className="text-xs text-muted-foreground leading-relaxed">{s.detail}</p>
                {i < steps.length - 1 && (
                  <ArrowRight className="hidden lg:block absolute -right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/30" />
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      <FeatureSection
        id="features"
        title="Capture & Identification"
        subtitle="Photograph rack sections, pin reels accurately, and speed up data entry with catalog lookup and AI-assisted drafting."
        features={coreFeatures}
        className="bg-background"
      />

      <FeatureSection
        title="Mobile Floor & Offline Queue"
        subtitle="Engineered for warehouse aisles where speed matters and signal drops between racks."
        features={mobileFeatures}
        className="bg-muted/50 border-y"
      />

      <FeatureSection
        title="Live Collaboration & Review"
        subtitle="Keep floor counters, reviewers, and guests aligned in real time with clear audit trails."
        features={collaborationFeatures}
        className="bg-background"
      />

      <FeatureSection
        title="Reconciliation & Audit Exports"
        subtitle="Reconcile physical counts against expected stock and deliver audit-ready documentation."
        features={exportFeatures}
        className="bg-muted/50 border-y"
      />

      <FeatureSection
        title="Organization, Recovery & Security"
        subtitle="Manage sessions cleanly across warehouses with built-in safeguards and optional field encryption."
        features={managementFeatures}
        className="bg-background"
      />

      <section className="bg-gradient-to-br from-neutral-900 via-stone-900 to-amber-950 py-16 px-4">
        <div className="max-w-2xl mx-auto text-center space-y-6">
          <h2 className="text-2xl font-bold text-white">Ready to Streamline Your Next Wire Count?</h2>
          <p className="text-amber-100/60 max-w-md mx-auto">
            Create an account to launch your first counting session, invite your crew, and turn floor photos into reconciled PDF and Excel audit reports.
          </p>
          <div className="flex items-center justify-center gap-3 flex-wrap">
            <a href={`${basePath}/sign-up`}>
              <Button size="lg" className="bg-amber-600 border-amber-700 text-white h-12 px-8 text-base" data-testid="button-login-cta">
                Create Account
                <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            </a>
            <a href="#features">
              <Button size="lg" variant="outline" className="border-amber-500/40 text-amber-100 backdrop-blur-sm bg-white/5 h-12 px-8 text-base" data-testid="button-features-cta">
                Explore Capabilities
              </Button>
            </a>
          </div>
        </div>
      </section>

      <ContactSection />

      <footer className="bg-muted/50 border-t py-8 px-4">
        <div className="max-w-5xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <img src={reelIconPath} className="h-3.5 w-3.5 rounded" alt="" />
            <span className="font-medium">Master Reel Counter</span>
          </div>
          <div className="flex items-center gap-6">
            <a href="#how-it-works" className="hover:text-foreground transition-colors" data-testid="link-footer-how">How It Works</a>
            <a href="#features" className="hover:text-foreground transition-colors" data-testid="link-footer-features">Features</a>
            <a href="#contact" className="hover:text-foreground transition-colors" data-testid="link-footer-contact">Contact</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
