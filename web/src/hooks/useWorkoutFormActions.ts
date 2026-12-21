import {
  createWorkout,
  getWorkout,
  updateWorkout as updateWorkoutApi,
} from "../api";
import type { AskConfirmOptions, Workout, WorkoutStep } from "../types";
import { MESSAGES, toErrorMessage } from "../utils/messages";
import { UI_TEXT } from "../utils/uiText";

// UseWorkoutFormActionsArgs describes dependencies for workout form actions.
type UseWorkoutFormActionsArgs = {
  currentUserId: string | null;
  editingWorkout: Workout | null;
  workoutDirty: boolean;
  setSelectedWorkoutId: (id: string | null) => void;
  setEditingWorkout: (workout: Workout | null) => void;
  setWorkoutDirty: (dirty: boolean) => void;
  setShowWorkoutForm: (show: boolean) => void;
  setWorkouts: (updater: (prev: Workout[] | null) => Workout[] | null) => void;
  reloadWorkouts?: () => void;
  askConfirm: (
    message: string,
    options?: AskConfirmOptions,
  ) => Promise<boolean>;
  notify?: (message: string) => Promise<void>;
};

// useWorkoutFormActions centralizes create/update/close workflow for workouts.
export function useWorkoutFormActions({
  currentUserId,
  editingWorkout,
  workoutDirty,
  setSelectedWorkoutId,
  setEditingWorkout,
  setWorkoutDirty,
  setShowWorkoutForm,
  setWorkouts,
  reloadWorkouts,
  askConfirm,
  notify,
}: UseWorkoutFormActionsArgs) {
  // saveWorkout creates a new workout for the current user.
  const saveWorkout = async (payload: {
    name: string;
    steps: WorkoutStep[];
  }) => {
    // Guard: require an authenticated user before saving.
    if (!currentUserId) {
      const error = new Error(UI_TEXT.errors.loginRequiredSave);
      await notify?.(error.message);
      throw error;
    }

    try {
      const created = await createWorkout({
        userId: currentUserId,
        name: payload.name,
        steps: payload.steps,
      });

      // Prepend the new workout to local state.
      setWorkouts((prev) => (prev ? [created, ...prev] : [created]));
      setSelectedWorkoutId(created.id);
      setEditingWorkout(created);
      setWorkoutDirty(false);
    } catch (err) {
      await notify?.(toErrorMessage(err, MESSAGES.saveWorkoutFailed));
      throw err;
    }
  };

  // updateWorkout persists updates and refreshes local cache.
  const updateWorkout = async (payload: {
    id: string;
    name: string;
    steps: WorkoutStep[];
  }) => {
    // Guard: require an authenticated user before updating.
    if (!currentUserId) {
      const error = new Error(UI_TEXT.errors.loginRequiredUpdate);
      await notify?.(error.message);
      throw error;
    }

    try {
      const updated = await updateWorkoutApi(payload.id, {
        userId: currentUserId,
        name: payload.name,
        steps: payload.steps,
        tags: editingWorkout?.tags,
        favorite: editingWorkout?.favorite,
      });

      // Prefer fetching fresh data if the API response is partial.
      let fresh = updated;
      try {
        fresh = await getWorkout(updated.id);
      } catch {
        // ignore and fallback to update response
      }

      setWorkouts((prev) =>
        prev ? prev.map((w) => (w.id === fresh.id ? fresh : w)) : [fresh],
      );

      reloadWorkouts?.();

      setSelectedWorkoutId(fresh.id);
      setEditingWorkout(fresh);
      setWorkoutDirty(false);
    } catch (err) {
      await notify?.(toErrorMessage(err, MESSAGES.updateWorkoutFailed));
      throw err;
    }
  };

  // closeWorkoutModal hides the modal and guards against unsaved edits.
  const closeWorkoutModal = async () => {
    if (workoutDirty) {
      const discard = await askConfirm(UI_TEXT.prompts.unsavedChanges);
      if (!discard) return;
    }
    setShowWorkoutForm(false);
    setEditingWorkout(null);
    setWorkoutDirty(false);
  };

  return { saveWorkout, updateWorkout, closeWorkoutModal };
}
