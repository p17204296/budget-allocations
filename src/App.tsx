import { FloatingSaveProvider, useManualFormPending, useSavePromptVisible } from "./components/FloatingSave";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { Workspace } from "../convex/workspaceValidators";
import { SignInForm } from "./SignInForm";
import { SignOutButton } from "./SignOutButton";
import { toast, Toaster, type ToasterProps } from "sonner";
import { BudgetPlanner, type TabId } from "./components/BudgetPlanner";
import { FeedbackDialog } from "./components/FeedbackDialog";
import { ConfirmDialog, EmptyState, Icon, PageHeader } from "./components/ui";
import { WorkspaceChooser, WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { FundInvitation, FundInvitationNotice } from "./components/FundInvitation";
import { CreateFund } from "./components/CreateFund";
import { FundAdministration, PaymentChecks, VotingPrivacy } from "./components/FundAdministration";
import { ConstitutionNotice, MemberConstitution, MemberConstitutionReview, MemberReactivation } from "./components/FundConstitution";
import { ConstitutionEditor } from "./components/ConstitutionEditor";
import { FundDocuments } from "./components/FundDocuments";
import { FundClaims } from "./components/FundClaims";
import { FundContributions } from "./components/FundContributions";
import { FundLedger } from "./components/FundLedger";
import { FundRoles } from "./components/FundRoles";
import { FundAudit, FundLoans, FundOverview, FundReports } from "./components/FundOverview";
import { WorkspaceLayout, type WorkspaceTab } from "./components/WorkspaceLayout";
import type { DashboardAccount } from "./components/DashboardIdentity";

import { NavigationGuardProvider, useNavigationGuard } from "./hooks/NavigationGuard";
import { useWorkspaceLocation } from "./hooks/useWorkspaceLocation";
import { useFundInviteToken } from "./hooks/useFundInviteToken";
import { budgetName, budgetWorkspace, getOpeningWorkspace, workspacePath, type Fund } from "./lib/workspaces";

type ToastPosition = NonNullable<ToasterProps["position"]>;

const MOBILE_TOAST_OFFSET = { top: 80, right: 14, left: 14 };
const TABLET_TOAST_OFFSET = { top: 92, right: 28 };
const DESKTOP_TOAST_OFFSET = { right: 34, bottom: 28 };
const APP_TOAST_OPTIONS: NonNullable<ToasterProps["toastOptions"]> = {
  style: {
    background: "#fffdf8",
    border: "1px solid #d9d4c8",
    color: "#18352c",
    borderRadius: "14px",
  },
};

function getToastPosition(): ToastPosition {
  if (typeof window === "undefined") return "top-center";
  if (window.matchMedia("(min-width: 900px)").matches) return "bottom-right";
  if (window.matchMedia("(min-width: 600px)").matches) return "top-right";
  return "top-center";
}

function ResponsiveToaster() {
  const savePromptVisible = useSavePromptVisible();
  const [position, setPosition] = useState<ToastPosition>(getToastPosition);

  useEffect(() => {
    const tablet = window.matchMedia("(min-width: 600px)");
    const desktop = window.matchMedia("(min-width: 900px)");
    const updatePosition = () => setPosition(desktop.matches ? "bottom-right" : tablet.matches ? "top-right" : "top-center");

    tablet.addEventListener("change", updatePosition);
    desktop.addEventListener("change", updatePosition);
    return () => {
      tablet.removeEventListener("change", updatePosition);
      desktop.removeEventListener("change", updatePosition);
    };
  }, []);

  const effectivePosition = savePromptVisible && position === "bottom-right" ? "top-right" : position;
  const offset = effectivePosition === "bottom-right" ? DESKTOP_TOAST_OFFSET : TABLET_TOAST_OFFSET;

  return <Toaster position={effectivePosition} offset={offset} mobileOffset={MOBILE_TOAST_OFFSET} toastOptions={APP_TOAST_OPTIONS} />;
}

export default function App() {
  return <FloatingSaveProvider><NavigationGuardProvider><AppShell /></NavigationGuardProvider></FloatingSaveProvider>;
}

function AppShell() {
  const { navigate, busy } = useNavigationGuard();
  const manualFormPending = useManualFormPending();
  const [confirmDiscard, setConfirmDiscard] = useState<((discard: boolean) => void) | null>(null);
  const confirmLeave = useCallback(async () => !manualFormPending ||
    await new Promise<boolean>((resolve) => setConfirmDiscard(() => resolve)), [manualFormPending]);
  const navigateWorkspace = useCallback((action: () => void) => navigate(async () => {
    if (await confirmLeave()) action();
  }), [confirmLeave, navigate]);
  const { pathname, openPath } = useWorkspaceLocation(navigateWorkspace);
  const { isAuthenticated, isLoading: authLoading } = useConvexAuth();
  const workspaceTrigger = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const focusDestination = useRef(false);
  const personalHomeAccount = useRef<Id<"users"> | null>(null);
  const routeAccount = useRef<Id<"users"> | null>(null);
  const lastFundPath = useRef<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const loggedInUser = useQuery(api.auth.loggedInUser, isAuthenticated ? {} : "skip");
  const accountId = loggedInUser?._id;
  const regular = isAuthenticated && loggedInUser != null && !loggedInUser.isAnonymous;
  const { results: funds, status: listStatus, loadMore } = usePaginatedQuery(
    api.workspaces.listFunds, regular ? {} : "skip", { initialNumItems: 16 },
  );
  const settings = useQuery(api.workspaces.getOpeningSettings, regular ? {} : "skip");
  const saveOpeningWorkspace = useMutation(api.workspaces.setOpeningWorkspace).withOptimisticUpdate(
    (store, args) => {
      const previous = store.getQuery(api.workspaces.getOpeningSettings, {});
      if (previous) store.setQuery(api.workspaces.getOpeningSettings, {}, { ...previous, openingWorkspace: args.workspace });
    },
  );
  const recordOpenedWorkspace = useMutation(api.workspaces.recordOpenedWorkspace);
  const [, segment, requestedFundId, ...fundSubpage] = pathname.split("/");
  const isFundPath = segment === "fund";
  const isInvitePath = isFundPath && requestedFundId === "invite" && !fundSubpage.slice(1).some(Boolean);
  const invitationId = isInvitePath ? fundSubpage[0] || undefined : undefined;
  const isCreatePath = isFundPath && requestedFundId === "new" && !fundSubpage.some(Boolean);
  const invitation = useFundInviteToken(isInvitePath && !invitationId);
  const emailInviteToken = invitation.token;
  const invitationSource = useMemo(() => invitationId ? { invitationId }
    : emailInviteToken != null ? { token: emailInviteToken } : emailInviteToken, [invitationId, emailInviteToken]);
  const [subpage, resourcePart, ...rest] = fundSubpage;
  const fundResource = (subpage === "constitution" || subpage === "claims" || subpage === "reports") && resourcePart && !rest.some(Boolean) ? resourcePart : undefined;
  const fundPage = fundSubpage.slice(1).some(Boolean) && !fundResource ? "unavailable" : subpage ?? "";
  const membershipsReady = listStatus === "Exhausted";
  const hasFunds = funds.length > 0;
  const fundId = requestedFundId || funds[0]?.fundId;
  const listedFund = isFundPath && !isInvitePath && !isCreatePath && membershipsReady && funds.find((fund) => fund.fundId === fundId);
  const fundHome = useQuery(api.workspaces.getFundHome, regular && listedFund ? { fundId: listedFund.fundId } : "skip");
  const ordinaryHome = pathname === "/";
  const routeFromAnotherAccount = !ordinaryHome && !isInvitePath && routeAccount.current !== null &&
    accountId !== undefined && accountId !== routeAccount.current;
  const opening = ordinaryHome && regular && membershipsReady && settings && personalHomeAccount.current !== accountId
    ? getOpeningWorkspace(funds, settings)
    : undefined;
  const resolving = authLoading || (!isAuthenticated && busy) || (isAuthenticated && loggedInUser === undefined) ||
    (regular && !isInvitePath && (!membershipsReady || !settings || (!!listedFund && fundHome === undefined))) ||
    routeFromAnotherAccount || opening?.kind === "fund";
  const choosing = !resolving && opening === null;
  const showingBudget = isAuthenticated && !resolving && !choosing && !isFundPath;
  const currentFundId = isAuthenticated && !resolving ? fundHome?.fundId : undefined;

  useEffect(() => {
    document.title = currentFundId && fundHome ? `${fundHome.name} | Budget Allocations` : "Budget Allocations";
  }, [currentFundId, fundHome]);

  useEffect(() => {
    if (listStatus === "CanLoadMore") loadMore(16);
  }, [listStatus, loadMore]);

  useEffect(() => {
    if (!accountId) return;
    // A sign-in in another tab can replace the account without replacing this tab's URL.
    if (routeFromAnotherAccount) {
      lastFundPath.current = null;
      setActiveTab("overview");
      openPath("/", true);
    }
    routeAccount.current = accountId;
  }, [accountId, openPath, routeFromAnotherAccount]);

  useEffect(() => {
    if (!isAuthenticated) personalHomeAccount.current = null;
    if (!opening) return;
    if (opening.kind === "fund" || hasFunds) openPath(workspacePath(opening), true);
    else personalHomeAccount.current = accountId ?? null;
  }, [accountId, hasFunds, isAuthenticated, opening, openPath]);

  useEffect(() => {
    if (!resolving && focusDestination.current) {
      focusDestination.current = false;
      (workspaceTrigger.current ?? main.current)?.focus({ preventScroll: true });
    }
  }, [pathname, resolving]);

  useEffect(() => {
    if (!regular || !accountId) return;
    const workspace = currentFundId
      ? { kind: "fund" as const, fundId: currentFundId }
      : showingBudget && hasFunds ? budgetWorkspace : null;
    if (workspace) {
      void recordOpenedWorkspace({ workspace }).catch(() => toast.error("Couldn’t remember the last workspace."));
    }
  }, [accountId, currentFundId, hasFunds, recordOpenedWorkspace, regular, showingBudget]);

  useEffect(() => {
    if (resolving) return;
    if (isAuthenticated && currentFundId) {
      lastFundPath.current = pathname;
    } else {
      if (isAuthenticated && lastFundPath.current === pathname) {
        toast.info("Your fund access has changed. Budget Allocations is still available.");
        openPath(workspacePath(budgetWorkspace), true);
      }
      lastFundPath.current = null;
    }
  }, [currentFundId, isAuthenticated, openPath, pathname, resolving]);

  const chooseWorkspace = (workspace: Workspace) => {
    void navigateWorkspace(() => {
      if (workspace.kind === "budget") setActiveTab("overview");
      const path = workspacePath(workspace);
      if (isInvitePath) invitation.forget();
      if (path !== pathname) focusDestination.current = true;
      openPath(path, choosing || isInvitePath);
      if (path !== pathname) window.scrollTo({ top: 0, behavior: "instant" });
    });
  };

  const onSignOut = () => {
    setIsFeedbackOpen(false);
    setActiveTab("overview");
    if (!isInvitePath) openPath("/", true);
  };

  const finishDiscard = (discard: boolean) => {
    confirmDiscard?.(discard);
    setConfirmDiscard(null);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        {(showingBudget || currentFundId) && settings && funds.length > 0 ? (
          <WorkspaceSwitcher
            fund={fundHome ?? null}
            funds={funds}
            openingWorkspace={settings.openingWorkspace}
            onChoose={chooseWorkspace}
            onSetOpening={(workspace) => {
              void saveOpeningWorkspace({ workspace }).catch(() => toast.error("Couldn’t save your opening workspace. Try again."));
            }}
            disabled={busy}
            trigger={workspaceTrigger}
          />
        ) : (
          <button type="button" className="brand-lockup" onClick={() => {
            if (isFundPath && isAuthenticated && !resolving) chooseWorkspace(budgetWorkspace);
            else void navigate(() => setActiveTab("overview"));
          }} aria-label="Go to overview">
            <img src="/budget-allocations-logo.png" alt="" className="brand-logo" />
            <div><p>Budget</p><strong>Allocations</strong></div>
          </button>
        )}
        {isAuthenticated && (
          <div className="topbar-actions">
            {(showingBudget || currentFundId) && (
              <button type="button" className="feedback-button" onClick={() => setIsFeedbackOpen(true)} aria-label="Give feedback" title="Give feedback"><Icon name="feedback" /><span>Feedback</span></button>
            )}
            <SignOutButton onSignOut={onSignOut} confirmSignOut={confirmLeave} />
          </div>
        )}
        {isAuthenticated && <FeedbackDialog open={isFeedbackOpen} page={currentFundId ? "fund" : activeTab} onClose={() => setIsFeedbackOpen(false)} />}
      </header>
      <main className="app-main" tabIndex={-1} ref={main}>
        {regular && (showingBudget || currentFundId || choosing) && <FundInvitationNotice key={accountId}
          onReview={(id) => void navigateWorkspace(() => {
            focusDestination.current = true;
            openPath(`/fund/invite/${id}`);
            window.scrollTo({ top: 0, behavior: "instant" });
          })} />}
        {(showingBudget || currentFundId) && funds.map((fund) => (
          fundPage === "review" && currentFundId === fund.fundId ? null :
            <ConstitutionNotice key={fund.fundId} fundId={fund.fundId} fundName={fund.name}
              onReview={() => void navigateWorkspace(() => {
                focusDestination.current = true;
                openPath(`${workspacePath({ kind: "fund", fundId: fund.fundId })}/review`);
              })} />
        ))}
        {resolving ? (
          <div className="loading-state" role="status">
            <span className="loading-mark"><Icon name="overview" /></span>
            <p>Opening your workspace…</p>
          </div>
        ) : !isAuthenticated && !(isInvitePath && invitationSource === null) ? (
          <SignInPage fundLink={isFundPath} invitation={isInvitePath} />
        ) : isInvitePath ? (
          <FundInvitation key={invitationId ?? invitation.token ?? ""} source={invitationSource} regular={regular}
            onBudget={() => chooseWorkspace(budgetWorkspace)}
            onFund={(fundId) => chooseWorkspace({ kind: "fund", fundId })} />
        ) : isCreatePath ? (
          <CreateFund regular={regular} onBack={() => void navigateWorkspace(() => {
            setActiveTab(regular ? "settings" : "overview");
            focusDestination.current = true;
            openPath(workspacePath(budgetWorkspace));
          })} onCreated={(fundId) => {
            focusDestination.current = true;
            openPath(workspacePath({ kind: "fund", fundId }), true);
            window.scrollTo({ top: 0, behavior: "instant" });
          }} onOpen={(fundId) => chooseWorkspace({ kind: "fund", fundId })} />
        ) : isFundPath && fundPage === "reactivate" && requestedFundId ? (
          <MemberReactivation requestedFundId={requestedFundId} onFund={(fundId) => chooseWorkspace({ kind: "fund", fundId })}
            onBack={() => chooseWorkspace(budgetWorkspace)} />
        ) : choosing ? (
          <WorkspaceChooser funds={funds} onChoose={chooseWorkspace} disabled={busy} />
        ) : showingBudget ? (
          <div className={`app-container${activeTab === "whatif" ? " planning-container" : ""}`}>
            <BudgetPlanner activeTab={activeTab} onTabChange={(tab) => {
              if (tab !== activeTab) void navigateWorkspace(() => setActiveTab(tab));
            }} isGuest={loggedInUser?.isAnonymous === true} account={loggedInUser ?? undefined} onCreateFund={regular ? () => void navigateWorkspace(() => {
              focusDestination.current = true;
              openPath("/fund/new");
              window.scrollTo({ top: 0, behavior: "instant" });
            }) : undefined} />
          </div>
        ) : fundHome ? (
          <FundHome key={fundHome.fundId} fund={fundHome} account={loggedInUser ?? undefined}
            page={fundPage} resourceId={fundResource}
            onHome={() => chooseWorkspace({ kind: "fund", fundId: fundHome.fundId })}
            onOpenPage={(...args) => void navigateWorkspace(() => {
              const [page, resourceId] = args;
              const path = `${workspacePath({ kind: "fund", fundId: fundHome.fundId })}/${page}`;
              const next = resourceId ? `${path}/${resourceId}` : path;
              if (next === pathname) return;
              focusDestination.current = true;
              openPath(next);
              window.scrollTo({ top: 0, behavior: "instant" });
            })} />
        ) : (
          <WorkspaceAccessMessage onContinue={() => chooseWorkspace(budgetWorkspace)} />
        )}
      </main>
      <ConfirmDialog
        open={confirmDiscard !== null}
        title="Discard unsaved changes?"
        description="Continuing will discard your unsaved edits."
        confirmLabel="Discard and continue"
        onConfirm={async () => { finishDiscard(true); }}
        onCancel={() => finishDiscard(false)}
      />
      <ResponsiveToaster />
    </div>
  );
}

type FundTab = "home" | "contributions" | "claims" | "documents" | "settings";
const fundTabs: WorkspaceTab<FundTab>[] = [
  { id: "home", label: "Home", icon: "overview" },
  { id: "contributions", label: "Contributions", mobileLabel: "Contribute", icon: "income" },
  { id: "claims", label: "Claims", icon: "allocations" },
  { id: "documents", label: "Documents", icon: "document" },
  { id: "settings", label: "Settings", icon: "settings" },
];

function FundHome(props: ComponentProps<typeof FundPage>) {
  const { fund, page, resourceId, onHome, onOpenPage } = props;
  const root = workspacePath({ kind: "fund", fundId: fund.fundId });
  const activeTab: FundTab = page === "claims" ? "claims"
    : page === "contributions" || page === "ledger" ? "contributions"
    : ["settings", "manage", "publish", "roles", "audit"].includes(page) ? "settings"
    : ["documents", "constitution", "review"].includes(page) ? "documents" : "home";
  return <div className="app-container">
    <WorkspaceLayout tabs={fundTabs} activeTab={activeTab} label="Fund sections" contentKey={`${page}/${resourceId ?? ""}`}
      tabHref={(tab) => tab === "home" ? root : `${root}/${tab}`}
      onTabChange={(tab) => { if (tab === "home") onHome(); else onOpenPage(tab); }}>
      <FundPage {...props} />
    </WorkspaceLayout>
  </div>;
}

function FundPage({ fund, account, page, resourceId, onHome, onOpenPage }: {
  fund: Fund;
  account?: DashboardAccount;
  page: string;
  resourceId?: string;
  onHome: () => void;
  onOpenPage: (...args: [page: "settings" | "constitution" | "documents" | "publish" | "claims" | "review" | "contributions" | "reports" | "ledger" | "audit" | "loans" | "roles"] |
    [page: "constitution", versionId: Id<"constitutionVersions">] | [page: "claims", claimId: Id<"fundClaims">] | [page: "reports", month: string]) => void;
}) {
  const canManage = useQuery(api.fundMembership.canManage, { fundId: fund.fundId });
  if (page === "constitution") return <MemberConstitution fundId={fund.fundId} versionId={resourceId}
    onHome={() => onOpenPage("documents")} />;
  if (page === "documents") return <FundDocuments fundId={fund.fundId} onConstitution={() => onOpenPage("constitution")}
    onVersion={(id) => onOpenPage("constitution", id)} onReviewRules={() => onOpenPage("review")} />;
  if (page === "review") return <MemberConstitutionReview fundId={fund.fundId} onBack={onHome}
    onAccepted={() => { toast.success("Agreement recorded."); onOpenPage("documents"); }} />;
  if (page === "claims") return <FundClaims fundId={fund.fundId} claimId={resourceId}
    onList={() => onOpenPage("claims")} onOpen={(id) => onOpenPage("claims", id)} onReviewRules={() => onOpenPage("review")}
    onFundSettings={() => onOpenPage("settings")} />;
  if (page === "contributions") return <FundContributions fundId={fund.fundId} onLedger={() => onOpenPage("ledger")} />;
  if (page === "ledger") return <FundLedger fundId={fund.fundId} onHome={onHome} />;
  if (page === "reports") return <FundReports fundId={fund.fundId} month={resourceId} onHome={onHome} onOpen={(month) => onOpenPage("reports", month)} />;
  if (page === "audit") return <FundAudit fundId={fund.fundId} onHome={onHome} />;
  if (page === "loans") return <FundLoans fundId={fund.fundId} onHome={onHome} />;
  if (page === "roles") return <FundRoles fundId={fund.fundId} onHome={onHome} />;
  if (page === "publish" && canManage) return <ConstitutionEditor fundId={fund.fundId} onBack={() => onOpenPage("settings")} />;
  if (page === "settings" || page === "manage") return (
    <section className="page-stack" aria-labelledby="fund-settings-heading">
      <PageHeader id="fund-settings-heading" title="Fund settings" description={fund.name} action={<div className="fund-admin-actions">
        <button type="button" className="btn-secondary" onClick={() => onOpenPage("roles")}>Roles and members</button>
        {canManage && <>
          <button type="button" className="btn-secondary" onClick={() => onOpenPage("publish")}>Manage fund rules</button>
          <button type="button" className="btn-secondary" onClick={() => onOpenPage("audit")}>Audit history</button>
        </>}
      </div>} />
      {canManage === undefined && <p role="status">Loading fund settings…</p>}
      {canManage && <FundAdministration fundId={fund.fundId} />}
      {canManage === false && <><PaymentChecks fundId={fund.fundId} /><VotingPrivacy fundId={fund.fundId} /></>}
    </section>
  );
  if (!page) return <FundOverview fundId={fund.fundId} name={fund.name} account={account} onClaim={(id) => onOpenPage("claims", id)} onPage={onOpenPage} onRoles={() => onOpenPage("roles")}
    onSetup={canManage ? () => onOpenPage("publish") : undefined} />;
  return (
    <section className="page-stack" aria-labelledby="fund-home-title">
      <PageHeader id="fund-home-title" title={fund.name} />
      {page === "publish" && canManage === undefined ? <p role="status">Checking access…</p> : (
        <div className="page-stack">
          <EmptyState title="Page unavailable" description="Open another section of the fund to continue." />
          <button type="button" className="btn-secondary" onClick={onHome}>Go to fund home</button>
        </div>
      )}
    </section>
  );
}

function WorkspaceAccessMessage({ onContinue }: { onContinue: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <section className="workspace-entry" aria-labelledby="workspace-access-title">
      <h1 ref={heading} id="workspace-access-title" tabIndex={-1}>Workspace unavailable</h1>
      <p>This link is unavailable for your account.</p>
      <button type="button" className="btn-primary" onClick={onContinue}>Open {budgetName}</button>
    </section>
  );
}

function SignInPage({ fundLink, invitation }: { fundLink: boolean; invitation: boolean }) {
  return (
    <div className="app-container">
        <div className="auth-layout">
          <div className="auth-intro">
            <p className="eyebrow">A calmer way to manage money</p>
            <h1>Your money,<br/><em>mapped clearly.</em></h1>
            <p className="auth-lead">Plan your monthly budget, give every pound a purpose, and know exactly what each account needs.</p>
            <div className="auth-points">
              <span><Icon name="overview" /> See the whole month at a glance</span>
              <span><Icon name="allocations" /> Turn plans into account transfers</span>
              <span><Icon name="shield" /> Private, simple and free to use</span>
            </div>
          </div>
          <div className="auth-card">
            <div className="auth-card-heading"><span><Icon name="spark" /></span><div><p>Welcome</p><h2>Make a plan that sticks.</h2></div></div>
            {fundLink && <p className="workspace-sign-in-note">{invitation ? "Sign in with the email address on your invitation." : "Sign in to continue to this workspace."}</p>}
            <SignInForm allowGuest={!invitation} />
          </div>
        </div>
    </div>
  );
}
