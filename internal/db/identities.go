package db

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/gi8lino/motus/internal/utils"
)

var (
	// ErrIdentityRegistrationDisabled denies provisioning an unknown external account.
	ErrIdentityRegistrationDisabled = errors.New("user registration is disabled")
	// ErrIdentityEmailInUse requires an administrator to link an existing local account.
	ErrIdentityEmailInUse = errors.New("an account already exists for this email")
	// ErrIdentityEmailInvalid rejects external identities without a usable email.
	ErrIdentityEmailInvalid = errors.New("identity provider did not supply a valid email")
)

// listAuthIdentities loads provider mappings keyed by their native Motus user.
func (s *Store) listAuthIdentities(ctx context.Context) (map[string][]AuthIdentity, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT user_id, provider, subject, email, display_name
		FROM auth_identities
		ORDER BY provider, subject
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	identities := make(map[string][]AuthIdentity)
	for rows.Next() {
		var userID string
		var identity AuthIdentity
		if err := rows.Scan(&userID, &identity.Provider, &identity.Subject, &identity.Email, &identity.Name); err != nil {
			return nil, err
		}
		identities[userID] = append(identities[userID], identity)
	}
	return identities, rows.Err()
}

// GetIdentityUser resolves a Motus user from a stable external identity.
func (s *Store) GetIdentityUser(ctx context.Context, provider, subject string) (*User, error) {
	row := s.pool.QueryRow(ctx, `
		SELECT u.id, u.name, u.is_admin, u.avatar_url, u.created_at
		FROM auth_identities i
		JOIN users u ON u.id = i.user_id
		WHERE i.provider = $1 AND i.subject = $2
	`, strings.TrimSpace(provider), strings.TrimSpace(subject))
	var user User
	if err := row.Scan(&user.ID, &user.Name, &user.IsAdmin, &user.AvatarURL, &user.CreatedAt); err != nil {
		return nil, err
	}
	return &user, nil
}

// ResolveExternalIdentity records a provider identity and returns its Motus user.
func (s *Store) ResolveExternalIdentity(
	ctx context.Context,
	provider, subject, email, name string,
	allowRegistration bool,
) (*User, error) {
	provider, subject = strings.TrimSpace(provider), strings.TrimSpace(subject)
	name = strings.TrimSpace(name)
	if !utils.ValidDisplayName(name) {
		name = ""
	}
	if provider == "" || subject == "" {
		return nil, errors.New("identity provider and subject are required")
	}
	if user, err := s.GetIdentityUser(ctx, provider, subject); err == nil {
		return s.refreshExternalProfile(ctx, user.ID, provider, subject, strings.TrimSpace(email), name)
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if !allowRegistration {
		return nil, ErrIdentityRegistrationDisabled
	}

	email, err := utils.NormalizeEmail(email)
	if err != nil {
		return nil, ErrIdentityEmailInvalid
	}
	// Never bind a newly seen external identity to an existing local account.
	// An administrator must link identities explicitly, so a mutable provider
	// email claim can never take over an existing account.
	if _, err := s.GetUser(ctx, email); err == nil {
		return nil, ErrIdentityEmailInUse
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	user := &User{ID: email, Name: strings.TrimSpace(name), CreatedAt: time.Now().UTC()}
	if user.Name == "" {
		user.Name = email
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO users(id, name, is_admin, avatar_url, password_hash, created_at)
		VALUES($1, $2, FALSE, '', '', $3)
	`, user.ID, user.Name, user.CreatedAt); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO auth_identities(provider, subject, user_id, email, display_name)
		VALUES($1, $2, $3, $4, $5)
	`, provider, subject, user.ID, email, name); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.GetIdentityUser(ctx, provider, subject)
}

// refreshExternalProfile synchronizes provider metadata and the effective name without changing ownership.
func (s *Store) refreshExternalProfile(ctx context.Context, userID, provider, subject, email, name string) (*User, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock the account first to serialize resets and provider-driven name changes.
	var override string
	if err := tx.QueryRow(ctx, `SELECT display_name_override FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&override); err != nil {
		return nil, err
	}
	result, err := tx.Exec(ctx, `
        UPDATE auth_identities
        SET email=COALESCE(NULLIF($4, ''), email), display_name=COALESCE(NULLIF($5, ''), display_name), last_seen_at=NOW()
        WHERE provider=$1 AND subject=$2 AND user_id=$3
    `, provider, subject, userID, email, name)
	if err != nil {
		return nil, err
	}
	if result.RowsAffected() == 0 {
		return nil, pgx.ErrNoRows
	}
	if override == "" && name != "" {
		if _, err := tx.Exec(ctx, `UPDATE users SET name=$2 WHERE id=$1 AND name<>$2`, userID, name); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.GetIdentityUser(ctx, provider, subject)
}
