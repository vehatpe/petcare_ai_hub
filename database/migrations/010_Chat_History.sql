/* =============================================================================
   PetCare AI Hub - Migration 010: AI CHAT HISTORY (SESSIONS & MESSAGES)
   - Tạo bảng dbo.ChatSessions và dbo.ChatMessages.
   - Re-runnable (idempotent), mỗi CREATE TABLE / CREATE INDEX ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.ChatSessions', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ChatSessions (
        SessionId UNIQUEIDENTIFIER NOT NULL,
        UserId UNIQUEIDENTIFIER NOT NULL,
        PetId UNIQUEIDENTIFIER NULL,
        Title NVARCHAR(100) NOT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatSessions_CreatedAt DEFAULT SYSUTCDATETIME(),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatSessions_UpdatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_ChatSessions PRIMARY KEY (SessionId),
        CONSTRAINT FK_ChatSessions_Users FOREIGN KEY (UserId) REFERENCES dbo.Users(UserId),
        CONSTRAINT FK_ChatSessions_Pets FOREIGN KEY (PetId) REFERENCES dbo.Pets(PetId) ON DELETE SET NULL
    );
END
GO

IF OBJECT_ID('dbo.ChatMessages', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ChatMessages (
        MessageId INT IDENTITY(1,1) NOT NULL,
        SessionId UNIQUEIDENTIFIER NOT NULL,
        Role VARCHAR(10) NOT NULL,
        Content NVARCHAR(MAX) NOT NULL,
        Sources NVARCHAR(MAX) NULL,
        Grounded BIT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ChatMessages_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_ChatMessages PRIMARY KEY (MessageId),
        CONSTRAINT FK_ChatMessages_ChatSessions FOREIGN KEY (SessionId) REFERENCES dbo.ChatSessions(SessionId) ON DELETE CASCADE,
        CONSTRAINT CK_ChatMessages_Role CHECK (Role IN ('user', 'assistant')),
        CONSTRAINT CK_ChatMessages_Sources_Json CHECK (Sources IS NULL OR ISJSON(Sources) = 1),
        CONSTRAINT CK_ChatMessages_Shape CHECK (
            (Role = 'user' AND Grounded IS NULL AND Sources IS NULL)
            OR (Role = 'assistant' AND Grounded IS NOT NULL)
        )
    );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ChatSessions_User' AND object_id = OBJECT_ID('dbo.ChatSessions'))
BEGIN
    CREATE INDEX IX_ChatSessions_User ON dbo.ChatSessions (UserId, UpdatedAt DESC);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ChatMessages_Session' AND object_id = OBJECT_ID('dbo.ChatMessages'))
BEGIN
    CREATE INDEX IX_ChatMessages_Session ON dbo.ChatMessages (SessionId, CreatedAt, MessageId);
END
GO
