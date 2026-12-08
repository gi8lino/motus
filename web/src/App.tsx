import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Box,
  Card,
  CardContent,
  CircularProgress,
  CssBaseline,
  ThemeProvider,
  Typography,
} from "@mui/material";
import {
  getCurrentUser,
  getWorkout,
  logoutUser,
  setupUser,
  updateTrainingFeedback,
  updateUserName,
} from "./api";

import type { User, View } from "./types";

import { useTrainingTimer } from "./hooks/useTrainingTimer";
import { useDialog } from "./hooks/useDialog";
import { useViewState } from "./hooks/useViewState";
import { useAppConfig } from "./hooks/useAppConfig";
import { resolveAuthEntry, resolveAuthView } from "./utils/authEntry";
import { useWorkoutsData } from "./hooks/useWorkoutsData";
import { useUserDefaults } from "./hooks/useUserDefaults";

import { AppShell } from "./components/shell/AppShell";
import DialogModal from "./components/common/DialogModal";

import { PROMPTS, toErrorMessage } from "./utils/messages";
import { UI_TEXT } from "./utils/uiText";
import { useThemeController } from "./hooks/useThemeController";
import { useViewPreloader } from "./hooks/useViewPreloader";

import { useAuthActions } from "./hooks/useAuthActions";
import { useAdminActions } from "./hooks/useAdminActions";
import { useExerciseActions } from "./hooks/useExerciseActions";
import { useProfileActions } from "./hooks/useProfileActions";
import { useTrainingActions } from "./hooks/useTrainingActions";

import "./styles.css";

const loadLoginView = () => import("./components/pages/LoginPage");
const loadAdminView = () => import("./components/pages/AdminPage");
const loadWorkoutsView = () => import("./components/pages/WorkoutsPage");
const loadTrainingView = () => import("./components/pages/TrainingPage");
const loadHistoryView = () => import("./components/pages/HistoryPage");
const loadProfileView = () => import("./components/pages/ProfilePage");
const loadExercisesView = () => import("./components/pages/ExercisesPage");

const viewLoaders: Partial<Record<View, () => Promise<unknown>>> = {
  login: loadLoginView,
  admin: loadAdminView,
  workouts: loadWorkoutsView,
  training: loadTrainingView,
  history: loadHistoryView,
  profile: loadProfileView,
  exercises: loadExercisesView,
};

const preloadView = (view: View) => {
  void viewLoaders[view]?.();
};

const LoginView = lazy(() =>
  loadLoginView().then((module) => ({
    default: module.LoginView,
  })),
);
const AdminView = lazy(() =>
  loadAdminView().then((module) => ({
    default: module.AdminView,
  })),
);
const WorkoutsView = lazy(() =>
  loadWorkoutsView().then((module) => ({
    default: module.WorkoutsView,
  })),
);
const TrainingView = lazy(() =>
  loadTrainingView().then((module) => ({
    default: module.TrainingView,
  })),
);
const HistoryView = lazy(() =>
  loadHistoryView().then((module) => ({
    default: module.HistoryView,
  })),
);
const ProfileView = lazy(() =>
  loadProfileView().then((module) => ({
    default: module.ProfileView,
  })),
);
const ExercisesView = lazy(() =>
  loadExercisesView().then((module) => ({
    default: module.ExercisesView,
  })),
);

// resumeMessage formats a resume prompt for an in-progress training.
function resumeMessage(
  training?: ReturnType<typeof useTrainingTimer>["training"] | null,
) {
  if (!training) return "";
  const name = training.workoutName || "your workout";
  return `Resume ${name}?`;
}

function PageFallback() {
  return (
    <Card sx={{ maxWidth: 560, mx: "auto" }}>
      <CardContent
        sx={{
          minHeight: 220,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 2,
        }}
      >
        <CircularProgress size={28} />
        <Box>
          <Typography variant="h6">Loading view</Typography>
          <Typography color="text.secondary">
            Pulling in the next part of the app.
          </Typography>
        </Box>
      </CardContent>
    </Card>
  );
}

export default function App() {
  const { view, setView } = useViewState("training");

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const { theme, themeMode, setThemeMode } = useThemeController();

  // training view state
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(
    null,
  );

  // misc
  const [toast, setToast] = useState<string | null>(null);
  const [profileTab, setProfileTab] = useState<
    "settings" | "password" | "transfer"
  >("settings");
  const [exportWorkoutId, setExportWorkoutId] = useState("");

  const historyReloadGuard = useRef<string | null>(null);

  const {
    dialog,
    dialogValue,
    setDialogValue,
    closeDialog,
    notify,
    askConfirm,
    askPrompt,
  } = useDialog();

  const { config, authError, refreshConfig } = useAppConfig({
    view,
    setView,
    setCurrentUserId,
  });
  const allowRegistration = config?.allowRegistration ?? true;
  const authHeaderEnabled = config?.authHeaderEnabled ?? false;
  const oidcEnabled = config?.oidcEnabled ?? false;
  const setupRequired = config?.setupRequired ?? false;
  const appVersion = config?.version || "dev";
  const authEntry = config ? resolveAuthEntry(config, authError) : "ready";
  const activeProxyAuth = authHeaderEnabled && authEntry !== "setup";
  const displayView = resolveAuthView(authEntry, view);
  const {
    prefetchedViews,
    preloadView: handleViewPreload,
    setPrefetchedViews,
  } = useViewPreloader({
    preload: preloadView,
    authenticated: Boolean(currentUserId || activeProxyAuth),
    currentUser: null,
  });
  const {
    users,
    sounds,
    workouts,
    exercises,
    history,
    activeWorkouts,
    currentUser,
    currentUserLoader,
  } = useWorkoutsData({
    currentUserId,
    authHeaderEnabled: activeProxyAuth,
    view: displayView,
    prefetchedViews,
  });
  const exerciseCatalog = exercises.data || [];

  const {
    defaultStepSoundKey,
    defaultPauseDuration,
    defaultPauseSoundKey,
    defaultPauseAutoAdvance,
    repeatRestAfterLastDefault,
    pauseOnTabHidden,
    showHours,
    updateRepeatRestAfterLastDefault,
    updateDefaultStepSoundKey,
    updateDefaultPauseDuration,
    updateDefaultPauseSoundKey,
    updateDefaultPauseAutoAdvance,
    updatePauseOnTabHidden,
    updateShowHours,
  } = useUserDefaults({ currentUserId });

  const currentWorkoutName = useMemo(() => {
    if (!selectedWorkoutId) return "";
    return activeWorkouts.find((w) => w.id === selectedWorkoutId)?.name || "";
  }, [selectedWorkoutId, activeWorkouts]);

  // ---------- clear login errors when leaving login view ----------
  useEffect(() => {
    if (view === "login") setLoginError(null);
  }, [view]);

  // ---------- auto-redirect to training when local user logs in ----------
  useEffect(() => {
    if (setupRequired || authHeaderEnabled) return;
    if (currentUserId && view === "login") setView("training");
  }, [setupRequired, authHeaderEnabled, currentUserId, view, setView]);

  // ---------- force login when local auth has no user ----------
  useEffect(() => {
    if (setupRequired) {
      if (view !== "login") setView("login");
      return;
    }
    if (authHeaderEnabled) return;
    if (currentUserLoader.loading) return;
    if (!currentUserId && view !== "login") setView("login");
  }, [
    setupRequired,
    authHeaderEnabled,
    currentUserId,
    currentUserLoader.loading,
    view,
    setView,
  ]);

  // ---------- toast ----------
  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => setToast((t) => (t === message ? null : t)), 1800);
  }, []);

  // ---------- auth actions ----------
  const onLoginSuccess = (user: User) => {
    setCurrentUserId(user.id);
    setView("training");
  };

  const onRegisterSuccess = (user: User) => {
    users.setData?.((prev) => (prev ? [...prev, user] : [user]));
    setCurrentUserId(user.id);
  };

  const { login: handleLogin, register: handleRegister } = useAuthActions({
    setLoginError,
    onLoginSuccess,
    onRegisterSuccess,
  });

  // ---------- admin actions ----------
  const {
    toggleAdmin: handleToggleAdmin,
    backfillCatalog,
    revokeSessions: handleRevokeSessions,
    setLocalPassword: handleSetLocalPassword,
  } = useAdminActions({
    currentUserId,
    setUsers: (updater) => users.setData?.(updater),
    setView,
    notify,
  });

  // ---------- exercise actions ----------
  const {
    createExerciseEntry,
    addExercise: handleAddExercise,
    addCoreExercise: handleAddCoreExercise,
    renameExercise: handleRenameExercise,
    deleteExerciseEntry: handleDeleteExercise,
    toggleExerciseSides: handleToggleExerciseSides,
  } = useExerciseActions({
    isAdmin: Boolean(currentUser?.isAdmin),
    setExerciseCatalog: (update) =>
      exercises.setData((previous) =>
        typeof update === "function" ? update(previous || []) : update,
      ),
    askPrompt,
    askConfirm,
    notify,
    showToast,
  });

  // ---------- profile actions ----------
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const {
    exportSelectedWorkout: handleExportSelected,
    importWorkoutFile: handleImportSelected,
    importTestWorkout: handleImportTestWorkout,
    updatePassword: handlePasswordSubmit,
  } = useProfileActions({
    currentUserId,
    exportWorkoutId,
    setSelectedWorkoutId,
    setWorkouts: (updater) => workouts.setData?.(updater),
    showToast,
    notify,
  });

  // ---------- update user name ----------
  const handleUpdateName = useCallback(
    async (name: string) => {
      if (!currentUserId) throw new Error("No active user");
      await updateUserName(name);
      const updated = await getCurrentUser();
      users.setData?.((prev) =>
        prev
          ? prev.map((u) =>
              u.id === currentUserId ? { ...u, name: updated.name } : u,
            )
          : prev,
      );
    },
    [currentUserId, users],
  );

  // ---------- training timer ----------
  const {
    training,
    currentStep,
    displayedElapsed,
    restoredFromStorage,
    startFromState,
    startCurrentStep,
    pause,
    nextStep,
    finishAndLog,
    markSoundPlayed,
    updateExercisePerformance,
    clear: clearTraining,
  } = useTrainingTimer({ currentUserId });

  const [promptedResume, setPromptedResume] = useState(false);
  const [resumeSuppressed, setResumeSuppressed] = useState(false);

  const {
    startTraining: handleStartTraining,
    finishTraining: handleFinishTraining,
  } = useTrainingActions({
    selectedWorkoutId,
    training,
    currentWorkoutName,
    setTrainingView: () => setView("training"),
    setPromptedResume,
    setResumeSuppressed,
    startFromState,
    finishAndLog,
    historyReload: () => history.reload(),
    askConfirm,
    notify,
  });

  // prompt resume once
  useEffect(() => {
    if (!restoredFromStorage || !training || training.done) return;
    if (promptedResume || resumeSuppressed) return;
    setPromptedResume(true);
  }, [restoredFromStorage, training, promptedResume, resumeSuppressed]);

  // reset resume suppression when training clears
  useEffect(() => {
    if (!training) setResumeSuppressed(false);
  }, [training?.trainingId]);

  // Auto-advance is handled in the training timer hook to keep timing consistent.

  // refresh history once when a training logs
  useEffect(() => {
    if (
      training?.logged &&
      training.trainingId !== historyReloadGuard.current
    ) {
      historyReloadGuard.current = training.trainingId;
      history.reload();
    }
  }, [training?.logged, training?.trainingId, history]);

  // ---------- logout ----------
  const handleLogout = async () => {
    try {
      await logoutUser();
    } catch {
      // Clear local state even if the session already expired.
    }
    setCurrentUserId(null);
    setPrefetchedViews(new Set());
    setView("login");
    clearTraining();
  };

  useEffect(() => {
    const handleUnauthorized = () => {
      setCurrentUserId(null);
      setPrefetchedViews(new Set());
      clearTraining();
      setView("login");
    };
    window.addEventListener("motus:unauthorized", handleUnauthorized);
    return () =>
      window.removeEventListener("motus:unauthorized", handleUnauthorized);
  }, [clearTraining, setView]);

  // ---------- guards ----------
  if (!config) {
    return (
      <div className="shell">
        <main>
          <section className="panel">
            <p className="muted">Loading configuration…</p>
          </section>
        </main>
      </div>
    );
  }

  if (authEntry === "proxy-denied") {
    return (
      <div className="shell">
        <main>
          <section className="panel">
            <h3>Access denied</h3>
            <p className="muted">{authError}</p>
            <p className="muted small">
              The reverse proxy did not supply a valid user header.
            </p>
          </section>
        </main>
      </div>
    );
  }

  const resumeOpen = promptedResume && Boolean(training && !training.done);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline enableColorScheme />

      <AppShell
        view={displayView}
        onViewChange={setView}
        onViewPreload={handleViewPreload}
        currentUser={currentUser}
        authHeaderEnabled={activeProxyAuth}
        onLogout={
          !authHeaderEnabled && currentUserId ? handleLogout : undefined
        }
        resumeOpen={resumeOpen}
        resumeText={resumeMessage(training)}
        onResume={() => {
          setPromptedResume(false);
          setView("training");
          if (!training?.running) startCurrentStep();
          setToast(null);
          setResumeSuppressed(true);
        }}
        onDismissResume={() => {
          setPromptedResume(false);
          clearTraining();
          setResumeSuppressed(true);
        }}
        toast={toast}
        appVersion={appVersion}
      >
        <Suspense fallback={<PageFallback />}>
          {displayView === "login" && !activeProxyAuth && (
            <LoginView
              data={{
                allowRegistration,
                oidcEnabled,
                localLoginEnabled: config?.localLoginEnabled ?? false,
                localLoginRequested:
                  typeof window !== "undefined" &&
                  window.location.pathname.endsWith("/auth/local"),
                setupRequired,
                loginError,
              }}
              actions={{
                onLogin: handleLogin,
                onCreateUser: async (email, password) => {
                  try {
                    if (setupRequired) {
                      await setupUser(email, password);
                      // Re-read the server's completed setup state and the effective
                      // identity; a local setup session does not grant proxy/OIDC access.
                      await refreshConfig();
                    } else {
                      await handleRegister(email, password);
                      setView("training");
                    }
                  } catch (err) {
                    await notify(toErrorMessage(err, "Unable to create user"));
                  }
                },
                onClearError: () => setLoginError(null),
              }}
            />
          )}

          {displayView === "admin" && currentUser?.isAdmin && (
            <AdminView
              data={{
                users: users.data || [],
                loading: users.loading,
                currentUserId,
                allowRegistration,
              }}
              actions={{
                onToggleAdmin: handleToggleAdmin,
                onRevokeSessions: handleRevokeSessions,
                onSetLocalPassword: handleSetLocalPassword,
                onCreateUser: async (email, password) => {
                  try {
                    await handleRegister(email, password);
                  } catch (err) {
                    await notify(toErrorMessage(err, "Unable to create user"));
                  }
                },
                onBackfill: backfillCatalog,
              }}
            />
          )}

          {displayView === "workouts" && (
            <WorkoutsView
              workouts={activeWorkouts}
              loading={workouts.loading}
              setWorkouts={(updater) => workouts.setData?.(updater)}
              currentUserId={currentUserId}
              defaults={{
                defaultStepSoundKey,
                defaultPauseDuration,
                defaultPauseSoundKey,
                defaultPauseAutoAdvance,
                repeatRestAfterLastDefault,
              }}
              formData={{
                sounds: sounds.data || [],
                exerciseCatalog,
              }}
              services={{
                askConfirm,
                askPrompt,
                notifyUser: notify,
                onCreateExercise: createExerciseEntry,
                promptUser: askPrompt,
                onToast: showToast,
              }}
            />
          )}

          {displayView === "training" && (
            <TrainingView
              data={{
                workouts: activeWorkouts,
                selectedWorkoutId,
                startDisabled: !selectedWorkoutId || !currentUserId,
                startTitle: !selectedWorkoutId
                  ? PROMPTS.selectWorkoutFirst
                  : "",
                training,
                currentStep,
                elapsed: displayedElapsed,
                workoutName: currentWorkoutName,
                sounds: sounds.data || [],
                pauseOnTabHidden,
                showHours,
                history: history.data || [],
              }}
              actions={{
                onSelectWorkout: setSelectedWorkoutId,
                onStartTraining: handleStartTraining,
                markSoundPlayed,
                onStartStep: startCurrentStep,
                onPause: pause,
                onNext: nextStep,
                onFinishTraining: handleFinishTraining,
                onCopySummary: () => showToast(UI_TEXT.toasts.copiedSummary),
                onToast: showToast,
                onSaveFeedback: async (trainingId, notes, perceivedEffort) => {
                  if (!currentUserId) return;
                  await updateTrainingFeedback(trainingId, {
                    userId: currentUserId,
                    notes,
                    perceivedEffort,
                  });
                  history.reload();
                },
                onUpdateExercisePerformance: updateExercisePerformance,
              }}
            />
          )}

          {displayView === "history" && (
            <HistoryView
              data={{
                items: history.data || [],
                activeTraining: training,
              }}
              actions={{
                onResume: () => setView("training"),
                loadWorkout: getWorkout,
                onCopySummary: () => showToast(UI_TEXT.toasts.copiedSummary),
              }}
            />
          )}

          {displayView === "profile" && (
            <ProfileView
              data={{
                profileTab,
                currentName: currentUser?.name || "",
                themeMode,
                sounds: sounds.data || [],
                defaultStepSoundKey,
                defaultPauseDuration,
                defaultPauseSoundKey,
                defaultPauseAutoAdvance,
                repeatRestAfterLastDefault,
                pauseOnTabHidden,
                showHours,
                exportWorkoutId,
                activeWorkouts,
                importInputRef,
                authHeaderEnabled,
              }}
              actions={{
                onProfileTabChange: setProfileTab,
                onUpdateName: handleUpdateName,
                onThemeChange: setThemeMode,
                onDefaultStepSoundChange: updateDefaultStepSoundKey,
                onDefaultPauseDurationChange: updateDefaultPauseDuration,
                onDefaultPauseSoundChange: updateDefaultPauseSoundKey,
                onDefaultPauseAutoAdvanceChange: updateDefaultPauseAutoAdvance,
                onRepeatRestAfterLastDefaultChange:
                  updateRepeatRestAfterLastDefault,
                onPauseOnTabHiddenChange: updatePauseOnTabHidden,
                onShowHoursChange: updateShowHours,
                onExportWorkoutChange: setExportWorkoutId,
                onExportWorkout: handleExportSelected,
                onImportWorkout: handleImportSelected,
                onImportTestWorkout: handleImportTestWorkout,
                onPasswordChange: handlePasswordSubmit,
              }}
            />
          )}

          {displayView === "exercises" && (
            <ExercisesView
              data={{
                exercises: exerciseCatalog,
                loading: exercises.loading,
                isAdmin: Boolean(currentUser?.isAdmin),
              }}
              actions={{
                onAddExercise: handleAddExercise,
                onAddCoreExercise: handleAddCoreExercise,
                onRenameExercise: handleRenameExercise,
                onDeleteExercise: handleDeleteExercise,
                onToggleSides: handleToggleExerciseSides,
              }}
            />
          )}
        </Suspense>
      </AppShell>

      {dialog && (
        <DialogModal
          dialog={dialog}
          value={dialogValue}
          onValueChange={setDialogValue}
          onClose={closeDialog}
        />
      )}
    </ThemeProvider>
  );
}
