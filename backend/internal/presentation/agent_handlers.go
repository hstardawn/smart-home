package presentation

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/control"
)

func registerAgentRoutes(api *gin.RouterGroup, svc *control.Service) {
	api.POST("/agent/command", func(c *gin.Context) {
		var request struct {
			Text      string `json:"text"`
			SessionID string `json:"sessionId"`
		}
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "请求格式错误"})
			return
		}
		c.Set("auditAction", "agent_command")
		c.Set("auditDetail", request.Text)
		result, err := svc.AgentCommand(c.Request.Context(), request.Text, request.SessionID)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, result)
	})

	api.POST("/agent/previews/:token/confirm", func(c *gin.Context) {
		c.Set("auditAction", "agent_rule_confirm")
		result, err := svc.ConfirmAgentPreview(c.Request.Context(), c.Param("token"))
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, result)
	})
}
