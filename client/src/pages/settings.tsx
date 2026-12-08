import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ThemeToggle } from "@/components/theme-toggle";
import HelpMenu from "@/components/HelpMenu";
import { useAuth } from "@/hooks/use-auth";
import { useTheme } from "@/lib/theme-provider";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { LogoutGuardDialog } from "@/components/LogoutGuardDialog";

import SettingsTab from "./settings/SettingsTab";
import AdminTab from "./settings/AdminTab";



export default function SettingsPage() {
  const { user, identityId, identityAliases, logout } = useAuth();
  const { pendingCount } = useNetworkStatus(identityId, identityAliases);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [, setLocation] = useLocation();
  const { setThemeMode } = useTheme();
  const [activeTab, setActiveTab] = useState<string>(() =>
    typeof window !== "undefined" && window.location.hash === "#admin" ? "admin" : "settings"
  );
  const handleTabChange = (value: string) => {
    setActiveTab(value);
    if (typeof window !== "undefined") window.location.hash = value === "admin" ? "admin" : "";
  };
  useEffect(() => {
    const handleHash = () => setActiveTab(window.location.hash === "#admin" ? "admin" : "settings");
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);
  useEffect(() => {
    if (user && user.role !== "Admin" && activeTab === "admin") {
      setActiveTab("settings");
      if (typeof window !== "undefined") window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, [user, activeTab]);
  const isAdmin = user?.role === "Admin";
  const isOwnerUser = isAdmin;
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur">
        <div className="flex items-center justify-between gap-2 px-4 py-3 max-w-3xl mx-auto">
          <div className="flex items-center gap-2">
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setLocation("/")}
              data-testid="button-back-dashboard"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <Settings className="h-5 w-5 text-primary" />
            <span className="font-semibold text-sm">Settings</span>
          </div>
          <div className="flex items-center gap-1">
            <HelpMenu mode="dashboard" />
            <ThemeToggle />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => pendingCount > 0 ? setLogoutDialogOpen(true) : logout()}
              data-testid="button-logout"
            >
              Sign Out
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 pb-[50vh]">
        <div className="mb-6">
          <h1 className="text-2xl font-bold" data-testid="text-settings-title">Settings</h1>
        </div>

        <Tabs value={activeTab} onValueChange={handleTabChange}>
          <TabsList data-testid="tabs-settings">
            <TabsTrigger value="settings" data-testid="tab-trigger-settings">Settings</TabsTrigger>
            {(isAdmin || isOwnerUser) && (
              <TabsTrigger value="admin" data-testid="tab-trigger-admin">Admin</TabsTrigger>
            )}
          </TabsList>

          {/* ── Settings Tab ── */}
          <SettingsTab user={user} identityId={identityId} pendingCount={pendingCount} logout={logout} setLogoutDialogOpen={setLogoutDialogOpen} setThemeMode={setThemeMode} refreshDisabled={logoutDialogOpen} />

          <AdminTab identityId={identityId} activeTab={activeTab} isAdmin={isAdmin} refreshDisabled={logoutDialogOpen} />

        </Tabs>
      </main>

      {/* AlertDialogs — rendered outside main to avoid nesting issues */}
      <LogoutGuardDialog
        pendingCount={pendingCount}
        open={logoutDialogOpen}
        onOpenChange={setLogoutDialogOpen}
        onConfirm={logout}
      />
    </div>
  );
}
