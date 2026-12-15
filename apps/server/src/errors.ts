export class AppError extends Error {
 constructor(message:string,readonly statusCode=400,readonly code='INVALID_REQUEST'){super(message)}
}
export function ensure(condition:unknown,message:string,status=400,code='INVALID_REQUEST'):asserts condition { if(!condition)throw new AppError(message,status,code) }
