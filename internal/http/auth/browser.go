package httpauth

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"

	appkitauth "github.com/containeroo/appkit/auth"
	"github.com/containeroo/appkit/auth/browser"
	appkitproxy "github.com/containeroo/appkit/auth/proxy"
	appauth "github.com/gi8lino/motus/internal/application/authentication"
	"github.com/gi8lino/motus/internal/db"
	"github.com/gi8lino/motus/internal/http/response"
)

var _ Authenticator = (*browserAuthenticator)(nil)

// Mode is the shared AppKit browser authentication mode.
type Mode = appkitauth.Mode

const (
	ModeLocal = appkitauth.ModeLocal
	ModeProxy = appkitauth.ModeProxy
	ModeOIDC  = appkitauth.ModeOIDC
	ModeNone  = appkitauth.ModeNone
)

// ValidateConfig verifies deployment-managed browser authentication settings.
func ValidateConfig(config BrowserConfig) error {
	switch config.ModeOverride {
	case "", ModeLocal, ModeNone:
		return nil
	case ModeProxy:
		return nil
	case ModeOIDC:
		if strings.TrimSpace(config.OIDC.ClientSecret) == "" {
			return errors.New("oidc client secret is required")
		}
		if len(config.OIDC.SessionSecret) < 32 {
			return errors.New("oidc session secret must be at least 32 bytes")
		}
	default:
		return errors.New("unknown authentication mode")
	}
	return nil
}

// browserAuthenticator owns effective mode selection and interactive flow routing.
type browserAuthenticator struct {
	mu sync.RWMutex
	// primary authenticates the configured browser authentication mode.
	primary Authenticator
	// local authenticates recovery local browser sessions.
	local *Local
	// oidc starts and completes the configured OIDC browser flow.
	oidc *OIDC
	// mode identifies the configured primary browser authentication mode.
	mode Mode
	// allowRegistration reports the effective external identity provisioning policy.
	allowRegistration bool
	// localLoginEnabled exposes local recovery login outside local mode.
	localLoginEnabled bool
	// setupRequired reports whether the first-run setup flow is still active.
	setupRequired func() bool
	// setupCompleted records the completed first-run setup transaction.
	setupCompleted func()
	// prepared holds the runtime validated for the next matching persisted settings update.
	prepared *preparedAuthenticator
}

// configuredAuthenticator is one complete, not-yet-published browser authentication runtime.
type configuredAuthenticator struct {
	// primary authenticates requests after this configuration is published.
	primary Authenticator
	// oidc serves the interactive OIDC flow when OIDC is active.
	oidc *OIDC
	// mode identifies the effective primary authentication method.
	mode Mode
	// allowRegistration controls external identity provisioning for this configuration.
	allowRegistration bool
}

// preparedAuthenticator binds a validated runtime to the exact settings it can safely publish.
type preparedAuthenticator struct {
	// settings are the persisted values accepted during validation.
	settings db.AuthenticationSettings
	// configured is the runtime built from settings.
	configured configuredAuthenticator
}

// ConfigureBrowserAuth composes the complete browser authentication boundary.
func ConfigureBrowserAuth(
	ctx context.Context,
	config BrowserConfig,
	repository browserRepository,
) (BrowserAuth, error) {
	if err := ValidateConfig(config); err != nil {
		return BrowserAuth{}, err
	}
	settings, err := repository.AuthenticationSettings(ctx)
	if err != nil {
		return BrowserAuth{}, err
	}
	local := NewLocal(
		repository,
		config.SessionLifetime,
		CookieOptions{
			PublicURL:   config.PublicURL,
			RoutePrefix: config.RoutePrefix,
		},
	)
	browser := &browserAuthenticator{
		local:             local,
		localLoginEnabled: config.LocalLoginEnabled,
		setupRequired:     config.SetupRequired,
		setupCompleted:    config.SetupCompleted,
	}
	browser.local = browser.local.WithSetupCompleted(browser.completeSetup)
	configured, err := browser.configure(ctx, config, repository, settings)
	if err != nil {
		return BrowserAuth{}, err
	}
	browser.publish(configured)
	return BrowserAuth{
		Authenticator: browser,
		Local:         local,
		Current:       browser.current,
		Validate: func(ctx context.Context, settings db.AuthenticationSettings) error {
			return browser.validate(ctx, config, repository, settings)
		},
		ApplySettings: browser.applySettings,
		Login:         http.HandlerFunc(browser.login),
		Callback:      http.HandlerFunc(browser.callback),
	}, nil
}

// validate prepares the exact runtime that can be published after settings persistence succeeds.
func (b *browserAuthenticator) validate(
	ctx context.Context,
	config BrowserConfig,
	repository browserRepository,
	settings db.AuthenticationSettings,
) error {
	configured, err := b.configure(ctx, config, repository, settings)
	if err != nil {
		return err
	}
	b.mu.Lock()
	b.prepared = &preparedAuthenticator{settings: settings, configured: configured}
	b.mu.Unlock()
	return nil
}

// applySettings publishes a runtime previously accepted by Validate.
func (b *browserAuthenticator) applySettings(settings db.AuthenticationSettings) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.prepared == nil || !authenticationSettingsEqual(b.prepared.settings, settings) {
		return
	}
	b.publishLocked(b.prepared.configured)
	b.prepared = nil
}

// publish replaces the effective runtime with a fully configured authentication boundary.
func (b *browserAuthenticator) publish(configured configuredAuthenticator) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.publishLocked(configured)
}

// publishLocked publishes configured while b.mu is held.
func (b *browserAuthenticator) publishLocked(configured configuredAuthenticator) {
	b.mode = configured.mode
	b.primary = configured.primary
	b.oidc = configured.oidc
	b.allowRegistration = configured.allowRegistration
}

// configure creates one complete browser authentication runtime without publishing it.
func (b *browserAuthenticator) configure(
	ctx context.Context,
	config BrowserConfig,
	repository browserRepository,
	settings db.AuthenticationSettings,
) (configuredAuthenticator, error) {
	mode := settings.Mode
	if config.ModeOverride != "" {
		mode = config.ModeOverride
	}
	if err := validateSettings(mode, config, settings); err != nil {
		return configuredAuthenticator{}, err
	}
	allowRegistration := settings.AllowRegistration
	if config.AllowUserRegistrationOverride != nil {
		allowRegistration = *config.AllowUserRegistrationOverride
	}
	oidcLogin := appauth.NewOIDC(repository, allowRegistration)
	trustedProxyLogin := appauth.NewTrustedProxy(repository, allowRegistration)
	var primary Authenticator
	var oidcAuth *OIDC
	switch mode {
	case ModeLocal:
	// Local requests use the session resolver.
	case ModeNone:
		primary = NewNone(repository)
	case ModeProxy:
		proxySettings, err := appkitproxy.Resolve(appkitproxy.Options{
			Persisted: persistedProxyLayer(settings),
			Overrides: config.ProxyOverrides,
		})
		if err != nil {
			return configuredAuthenticator{}, err
		}
		primary, err = NewTrustedProxy(trustedProxyLogin, proxySettings)
		if err != nil {
			return configuredAuthenticator{}, err
		}
	case ModeOIDC:
		oidcConfig := config.OIDC
		oidcConfig.RoutePrefix = config.RoutePrefix
		if oidcConfig.GroupClaim == "" {
			oidcConfig.GroupClaim = settings.OIDCGroupClaim
		}
		if oidcConfig.Issuer == "" {
			oidcConfig.Issuer = settings.OIDCIssuer
		}
		if oidcConfig.ClientID == "" {
			oidcConfig.ClientID = settings.OIDCClientID
		}
		var err error
		oidcAuth, err = NewOIDC(ctx, oidcConfig, oidcLogin, b.local)
		if err != nil {
			return configuredAuthenticator{}, err
		}
	default:
		return configuredAuthenticator{}, errors.New("unknown authentication mode")
	}
	return configuredAuthenticator{
		primary:           primary,
		oidc:              oidcAuth,
		mode:              mode,
		allowRegistration: allowRegistration,
	}, nil
}

// current returns a consistent snapshot of browser-facing authentication state.
func (b *browserAuthenticator) current() BrowserState {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return BrowserState{
		Mode:              b.mode,
		AllowRegistration: b.allowRegistration,
		LocalLoginEnabled: b.mode == ModeLocal || b.localLoginEnabled,
	}
}

func (b *browserAuthenticator) Authenticate(r *http.Request) (db.User, error) {
	if b.requiresSetup() {
		return db.User{}, ErrUnauthenticated
	}
	b.mu.RLock()
	policy := browser.Policy{
		Mode:     b.mode,
		Recovery: b.localLoginEnabled,
	}
	if b.oidc != nil {
		policy.Issuer = b.oidc.issuer
	}
	provider := browser.Authenticator[db.User]{
		Policy:  policy,
		Session: b.local.sessionOrigin,
		Primary: b.primary,
	}
	b.mu.RUnlock()
	return provider.Authenticate(r)
}

func (b *browserAuthenticator) login(w http.ResponseWriter, r *http.Request) {
	if b.requiresSetup() {
		response.Problem(w, http.StatusNotFound, "Interactive login is unavailable.")
		return
	}
	b.mu.RLock()
	mode, oidcAuth := b.mode, b.oidc
	b.mu.RUnlock()
	if mode != ModeOIDC || oidcAuth == nil {
		response.Problem(w, http.StatusNotFound, "Interactive login is unavailable.")
		return
	}
	oidcAuth.login(w, r)
}

func (b *browserAuthenticator) callback(w http.ResponseWriter, r *http.Request) {
	b.mu.RLock()
	mode, oidcAuth := b.mode, b.oidc
	b.mu.RUnlock()
	if mode != ModeOIDC || oidcAuth == nil {
		response.Problem(w, http.StatusNotFound, "OIDC authentication is unavailable.")
		return
	}
	oidcAuth.callback(w, r)
}

// requiresSetup reports process-local first-run setup state without database access.
func (b *browserAuthenticator) requiresSetup() bool {
	return b.setupRequired != nil && b.setupRequired()
}

// completeSetup publishes the completed setup transition to the application state.
func (b *browserAuthenticator) completeSetup() {
	if b.setupCompleted != nil {
		b.setupCompleted()
	}
}

// persistedProxyLayer adapts configured database headers to appkit's resolution model.
// Empty legacy database lists mean "not configured" and inherit appkit defaults.
func persistedProxyLayer(settings db.AuthenticationSettings) appkitproxy.Layer {
	return appkitproxy.Layer{
		SubjectHeaders:     configuredHeaders(settings.TrustedSubjectHeaders),
		UsernameHeaders:    configuredHeaders(settings.TrustedUsernameHeaders),
		EmailHeaders:       configuredHeaders(settings.TrustedEmailHeaders),
		DisplayNameHeaders: configuredHeaders(settings.TrustedDisplayNameHeaders),
		GroupHeaders:       configuredHeaders(settings.TrustedGroupHeaders),
	}
}

// configuredHeaders returns nil for legacy unset lists and a distinct list otherwise.
func configuredHeaders(headers []string) *[]string {
	if len(headers) == 0 {
		return nil
	}
	cloned := append([]string{}, headers...)
	return &cloned
}

// validateSettings checks the effective non-secret and deployment-managed OIDC configuration.
func validateSettings(mode Mode, config BrowserConfig, settings db.AuthenticationSettings) error {
	switch mode {
	case ModeLocal, ModeNone, ModeProxy:
		// Proxy settings are resolved and validated by appkit in configure.
		return nil
	case ModeOIDC:
		if (strings.TrimSpace(settings.OIDCIssuer) == "" && strings.TrimSpace(config.OIDC.Issuer) == "") ||
			(strings.TrimSpace(settings.OIDCClientID) == "" && strings.TrimSpace(config.OIDC.ClientID) == "") {
			return errors.New("oidc issuer and client ID are required")
		}
		if strings.TrimSpace(config.OIDC.ClientSecret) == "" || len(config.OIDC.SessionSecret) < 32 {
			return errors.New("oidc client secret and a session secret of at least 32 bytes are required")
		}
		return nil
	default:
		return errors.New("unknown authentication mode")
	}
}

// authenticationSettingsEqual compares every persisted value used to configure browser authentication.
func authenticationSettingsEqual(left, right db.AuthenticationSettings) bool {
	if left.Mode != right.Mode || left.AllowRegistration != right.AllowRegistration ||
		left.TrustedAdminGroup != right.TrustedAdminGroup || left.OIDCIssuer != right.OIDCIssuer ||
		left.OIDCClientID != right.OIDCClientID || left.OIDCGroupClaim != right.OIDCGroupClaim ||
		left.OIDCGroupSync != right.OIDCGroupSync || left.OIDCGroupsAuthoritative != right.OIDCGroupsAuthoritative ||
		left.OIDCAdminGroup != right.OIDCAdminGroup {
		return false
	}
	return stringSlicesEqual(left.TrustedSubjectHeaders, right.TrustedSubjectHeaders) &&
		stringSlicesEqual(left.TrustedUsernameHeaders, right.TrustedUsernameHeaders) &&
		stringSlicesEqual(left.TrustedEmailHeaders, right.TrustedEmailHeaders) &&
		stringSlicesEqual(left.TrustedDisplayNameHeaders, right.TrustedDisplayNameHeaders) &&
		stringSlicesEqual(left.TrustedGroupHeaders, right.TrustedGroupHeaders)
}

// stringSlicesEqual reports whether two ordered string slices contain the same values.
func stringSlicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}
