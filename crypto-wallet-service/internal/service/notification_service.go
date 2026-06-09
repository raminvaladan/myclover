package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"go.uber.org/zap"
)

// NotificationService مستقیم به Supabase REST API مینویسه
// چون Go service نه به NestJS backend دسترسی داره نه به webapp

type NotificationService struct {
	supabaseURL string
	serviceKey  string
	httpClient  *http.Client
	logger      *zap.Logger
}

type notifPayload struct {
	UserID string `json:"user_id"`
	Type   string `json:"type"`
	Title  string `json:"title"`
	Body   string `json:"body"`
	Data   any    `json:"data"`
}

func NewNotificationService(supabaseURL, serviceKey string, logger *zap.Logger) *NotificationService {
	return &NotificationService{
		supabaseURL: supabaseURL,
		serviceKey:  serviceKey,
		httpClient:  &http.Client{Timeout: 5 * time.Second},
		logger:      logger,
	}
}

func (n *NotificationService) send(ctx context.Context, p notifPayload) {
	if n.supabaseURL == "" || n.serviceKey == "" {
		return
	}

	body, err := json.Marshal(p)
	if err != nil {
		return
	}

	url := fmt.Sprintf("%s/rest/v1/notifications", n.supabaseURL)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("apikey", n.serviceKey)
	req.Header.Set("Authorization", "Bearer "+n.serviceKey)
	req.Header.Set("Prefer", "return=minimal")

	resp, err := n.httpClient.Do(req)
	if err != nil {
		n.logger.Warn("notification send failed", zap.Error(err), zap.String("type", p.Type))
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		n.logger.Warn("notification insert failed", zap.Int("status", resp.StatusCode), zap.String("type", p.Type))
	}
}

// NotifyDeposit — به کاربری که USDT دریافت کرده
func (n *NotificationService) NotifyDeposit(ctx context.Context, userID string, amountUSDT float64, txHash string) {
	go n.send(ctx, notifPayload{
		UserID: userID,
		Type:   "deposit",
		Title:  "💰 Deposit Received",
		Body:   fmt.Sprintf("%.2f USDT has been added to your wallet.", amountUSDT),
		Data:   map[string]any{"amount_usdt": amountUSDT, "tx_hash": txHash},
	})
}

// NotifyWithdrawal — به کاربری که USDT فرستاده
func (n *NotificationService) NotifyWithdrawal(ctx context.Context, userID string, amountUSDT float64, toAddress, txHash string) {
	short := toAddress
	if len(toAddress) > 14 {
		short = toAddress[:8] + "..." + toAddress[len(toAddress)-6:]
	}
	go n.send(ctx, notifPayload{
		UserID: userID,
		Type:   "withdrawal",
		Title:  "↑ Withdrawal Sent",
		Body:   fmt.Sprintf("%.2f USDT sent to %s", amountUSDT, short),
		Data:   map[string]any{"amount_usdt": amountUSDT, "to_address": toAddress, "tx_hash": txHash},
	})
}

// NotifyPrize — به برنده لاتاری
func (n *NotificationService) NotifyPrize(ctx context.Context, userID string, amountUSDT float64, txHash string) {
	go n.send(ctx, notifPayload{
		UserID: userID,
		Type:   "lottery_won",
		Title:  "🏆 Prize Received!",
		Body:   fmt.Sprintf("%.2f USDT prize has been sent to your wallet.", amountUSDT),
		Data:   map[string]any{"amount_usdt": amountUSDT, "tx_hash": txHash},
	})
}

/* ───────────────────────────── admin alerts ─────────────────────────────────
   System alerts for ADMINS (the admin_alerts feed at /admin/alerts), NOT the user
   notifications table. Written via the raise_admin_alert() / resolve_admin_alert()
   RPCs with the service-role key. Best-effort + async — never blocks an on-chain op. */

// rpcCall posts a JSON body to a PostgREST RPC with the service-role key.
func (n *NotificationService) rpcCall(ctx context.Context, fn string, payload map[string]any) {
	if n.supabaseURL == "" || n.serviceKey == "" {
		return
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	url := fmt.Sprintf("%s/rest/v1/rpc/%s", n.supabaseURL, fn)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("apikey", n.serviceKey)
	req.Header.Set("Authorization", "Bearer "+n.serviceKey)
	req.Header.Set("Prefer", "return=minimal")

	resp, err := n.httpClient.Do(req)
	if err != nil {
		n.logger.Warn("admin alert rpc failed", zap.Error(err), zap.String("fn", fn))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		n.logger.Warn("admin alert rpc rejected", zap.Int("status", resp.StatusCode), zap.String("fn", fn))
	}
}

// AdminAlert raises (or coalesces) an admin alert. Pass a stable dedupKey so a recurring
// condition stays ONE open row instead of spamming a new one each time.
func (n *NotificationService) AdminAlert(ctx context.Context, level, category, title, detail, dedupKey string, data map[string]any) {
	if data == nil {
		data = map[string]any{}
	}
	var key any // send JSON null (not "") when there is no dedup key
	if dedupKey != "" {
		key = dedupKey
	}
	go n.rpcCall(ctx, "raise_admin_alert", map[string]any{
		"p_level":     level,
		"p_category":  category,
		"p_title":     title,
		"p_detail":    detail,
		"p_data":      data,
		"p_dedup_key": key,
		"p_source":    "wallet-service",
	})
}

// ResolveAdminAlert resolves a dedup'd admin alert once its condition has cleared.
func (n *NotificationService) ResolveAdminAlert(ctx context.Context, dedupKey string) {
	if dedupKey == "" {
		return
	}
	go n.rpcCall(ctx, "resolve_admin_alert", map[string]any{"p_dedup_key": dedupKey})
}
