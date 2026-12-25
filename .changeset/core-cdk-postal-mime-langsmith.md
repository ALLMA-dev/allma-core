---
"@allma/core-cdk": patch
---

Update `postal-mime` to 4 and `langsmith` to 0.16. The email trigger can now give different values for some messages:

- A repeated `From` or `Subject` header uses the first value, not the last. Repeated `Cc`, `Bcc` and `Reply-To` headers keep the message order.
- The subject and header values keep folded whitespace.
- A malformed `From` with two addresses and no comma gives no sender address.
- Body parts of a multipart email have no added final newline, and decoded body lines end with LF. Examine a trigger pattern that matches `\r\n` or a final newline.
- Text attachments keep their original line endings.
