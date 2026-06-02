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
